/** One turn: its controller, and the generator stepped by hand. */
import type { Speaking, Speech, Turn } from '../events.ts'
import { runInCall, type CallContext } from './context.ts'
import { guarded } from './guarded-signal.ts'
import { log } from './logger.ts'
import { attempt, isA, isAbortError } from './safe-text.ts'

export interface TurnRunOptions {
  readonly turnId: number
  /**
   * The call's context. The turn adds its own `turnId` and `turn`, and runs every `next()` and
   * `return()` inside that.
   */
  readonly context: CallContext
  /** Calls the customer's callback. It may throw, return nothing, a promise, or speech. */
  readonly speak: (turn: Turn) => Speaking
  /**
   * Puts one yielded value on the wire, synchronously. Throws `WireError` when the brain may not
   * yield it there: the turn then calls `return()` on the generator and ends as failed.
   */
  readonly onSpeech: (speech: Speech) => void
  /**
   * Called once, when nothing more of the turn can reach the wire. `cut`: interrupted, or the
   * session closed, and Voqalize closes the open speech itself. After `done` and `failed` the
   * callee closes it with a `SpeechEndFrame`. `error` is undefined unless `failed`.
   */
  readonly onSettled: (how: 'done' | 'failed' | 'cut', error: unknown) => void
}

/** How much a generator may yield in its cleanup, to nobody, before it is given up on. */
const CLEANUP_YIELDS = 100

export class TurnRun {
  readonly turnId: number
  readonly #options: TurnRunOptions
  readonly #controller = new AbortController()
  readonly #turn: Turn
  readonly #context: CallContext
  #generator: AsyncIterator<unknown> | null = null
  #started = false
  #cut = false
  #settled = false
  #finished = false
  /** The `return()` that a cut asked for. */
  #returned: Promise<void> | null = null

  constructor(options: TurnRunOptions) {
    this.turnId = options.turnId
    this.#options = options
    const signal = guarded(this.#controller.signal)
    // `race` is no method of a class, so that a callback may take it out: `{ signal, race }`.
    this.#turn = Object.freeze({ signal, race: <T>(work: PromiseLike<T>) => raceAbort(signal, work) })
    this.#context = { ...options.context, turnId: options.turnId, turn: this.#turn }
  }

  /** Aborts on a cut, and at the end of the turn once the generator has finished, `finally` included. */
  get signal(): AbortSignal {
    return this.#controller.signal
  }

  /**
   * Calls the callback and drives it. The first part runs at once, so turns and app messages start
   * in the order they arrived. Settles when the generator has finished. Never rejects.
   */
  start(): Promise<void> {
    if (this.#started || this.#cut) return Promise.resolve()
    this.#started = true
    // Every `next()` and `return()` inherits this context, and so do the customer's abort listeners.
    return runInCall(this.#context, () => this.#run())
  }

  /**
   * Ends the turn now. In one step: marks it cut, aborts the signal, calls `return()` without
   * waiting for it, and calls `onSettled('cut')`. Nothing it yields afterwards is looked at. Does
   * nothing the second time.
   */
  cut(): void {
    if (this.#cut || this.#finished) return
    this.#cut = true
    runInCall(this.#context, () => {
      this.#controller.abort(abortError(`turn ${this.turnId} was interrupted`))
      // After `failed` the generator is being returned already; the abort is all that is new.
      if (this.#generator !== null && !this.#settled) {
        this.#returned = this.#return(this.#generator).catch((error: unknown) => this.#logAfterCut(error))
      }
      this.#settle('cut', undefined)
    })
  }

  async #run(): Promise<void> {
    try {
      await this.#drive()
      this.#settle('done', undefined)
    } catch (error) {
      if (this.#cut) this.#logAfterCut(error)
      else this.#settle('failed', error)
    }
    await this.#returned
    this.#finished = true
    // Releases what listens to the signal. Nothing is left to stop.
    if (!this.#cut) this.#controller.abort(abortError(`turn ${this.turnId} is over`))
  }

  async #drive(): Promise<void> {
    const speaking: unknown = this.#options.speak(this.#turn)
    if (speaking === undefined || speaking === null) return
    if (!isAsyncIterable(speaking)) {
      if (!isThenable(speaking)) {
        throw new TypeError(
          `a speaking callback returned ${describe(speaking)}. Write it as an \`async *\` method that yields speech, or return nothing.`,
        )
      }
      if (isAsyncIterable(await speaking)) {
        log.warning('brain: a speaking callback returned a promise of speech, which is not spoken: write it as an `async *` method')
      }
      return
    }
    const generator = speaking[Symbol.asyncIterator]()
    this.#generator = generator
    // `speak` may have ended the session itself, and with it this turn.
    if (this.#cut) return
    while (true) {
      const step = await generator.next()
      if (this.#cut || step.done === true) return
      try {
        this.#options.onSpeech(step.value as Speech)
      } catch (error) {
        // Refused. Settled first, so that the open speech is closed on the wire before anything
        // that the generator's own cleanup sends.
        this.#settle('failed', error)
        await this.#return(generator)
        return
      }
      // What was yielded may have led to a cut, with no `next()` waiting that would tell.
      if (this.#cut) return
    }
  }

  /** Runs the generator's `finally`. One that yields there is not listened to, but may finish it. */
  async #return(generator: AsyncIterator<unknown>): Promise<void> {
    let step = await generator.return?.()
    // Not `return()` again: it would leave the cleanup at that `yield`.
    for (let i = 0; i < CLEANUP_YIELDS && step?.done === false; i++) step = await generator.next()
    if (step?.done === false) log.warning(`brain: turn ${this.turnId} goes on yielding after it was closed; giving up on it`)
  }

  #settle(how: 'done' | 'failed' | 'cut', error: unknown): void {
    if (this.#settled) {
      // Thrown by the cleanup of a turn that had failed already.
      if (how === 'failed') log.error(`brain: the cleanup of turn ${this.turnId} failed`, error)
      return
    }
    this.#settled = true
    this.#options.onSettled(how, error)
  }

  /** After a cut most code fails because it was told to stop, which is no news. */
  #logAfterCut(error: unknown): void {
    if (saysAborted(error, this.signal)) log.debug(`brain: turn ${this.turnId} stopped`, error)
    else log.error(`brain: turn ${this.turnId} failed after it was interrupted`, error)
  }
}

const isObject = (value: unknown): value is object =>
  (typeof value === 'object' && value !== null) || typeof value === 'function'

export const isAsyncIterable = (value: unknown): value is AsyncIterable<unknown> =>
  isObject(value) && typeof (value as Partial<AsyncIterable<unknown>>)[Symbol.asyncIterator] === 'function'

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  isObject(value) && typeof (value as Partial<PromiseLike<unknown>>).then === 'function'

/** The kind of a value, for an error message. Never the value: it may be what a caller said. */
export function describe(value: unknown): string {
  if (value === null || value === undefined) return String(value)
  if (typeof value !== 'object') return `a ${typeof value}`
  const name = attempt<unknown>(() => (value as { constructor?: { name?: unknown } }).constructor?.name, undefined)
  return typeof name === 'string' && name !== '' ? `a ${name}` : 'an object'
}

/** Libraries name this in their own ways: `AbortError`, `APIUserAbortError`, "Request was aborted." */
function saysAborted(error: unknown, signal: AbortSignal): boolean {
  if (error === signal.reason) return true
  if (!isA(error, Error)) return false
  return attempt(() => /abort|cancell?ed/i.test(`${error.name} ${error.constructor.name} ${error.message}`), false)
}

/**
 * `Turn.race`, also for waits of the SDK itself: rejects with an `AbortError` when `signal` aborts.
 * What `work` does afterwards is ignored, a failure too.
 */
export function raceAbort<T>(signal: AbortSignal, work: PromiseLike<T>): Promise<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>()
  const onAbort = (): void => reject(asAbortError(signal.reason))
  if (signal.aborted) onAbort()
  else signal.addEventListener('abort', onAbort, { once: true })
  const over = (): void => signal.removeEventListener('abort', onAbort)
  Promise.resolve(work).then(
    (value) => {
      over()
      resolve(value)
    },
    (error: unknown) => {
      over()
      reject(error)
    },
  )
  // A caller that forgets this promise must not end the process when the turn is over.
  promise.catch(() => {})
  return promise
}

function asAbortError(reason: unknown): Error {
  return isAbortError(reason) ? reason : abortError('the wait was aborted', reason)
}

/** An error named `AbortError`, as every wait that was cut rejects with. */
export function abortError(message: string, cause?: unknown): Error {
  const error = new Error(message, cause === undefined ? undefined : { cause })
  error.name = 'AbortError'
  return error
}
