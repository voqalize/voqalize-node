/** One run of `respond`: the wait for the model and for tools, how it ends, and what it cost. */
import type { Clock } from '../internal/clock.ts'
import { guarded } from '../internal/guarded-signal.ts'
import { log } from '../internal/logger.ts'
import { isAbortError } from '../internal/safe-text.ts'
import { abortError, raceAbort } from '../internal/turn.ts'
import { type ModelChunk, ModelUsage } from './model.ts'
import type { Unit } from './unit.ts'

/** Python's `round()`: a half goes to the even neighbour. */
export function roundHalfEven(value: number): number {
  const down = Math.floor(value)
  const rest = value - down
  if (rest !== 0.5) return rest < 0.5 ? down : down + 1
  return down % 2 === 0 ? down : down + 1
}

/** One piece of work for the record of the call. Its times are the clock's, not rounded. */
export interface Work {
  readonly kind: 'model' | 'tool'
  readonly name: string
  readonly started: number
  readonly first?: number | null
  readonly counts?: Record<string, number>
}

export interface LiveTurnOptions<Message> {
  /** The signal of the turn that is answered, or null outside of one. */
  readonly signal: AbortSignal | null
  readonly model: string
  readonly clock: Clock
  readonly report: (work: Work) => void
  /** Takes out of the conversation what a turn that was cut leaves unfinished. */
  readonly tidy: (turn: LiveTurn<Message>) => void
}

/**
 * It ends once: when the generator does, or in the instant of an interruption, inside the abort itself.
 * The second matters. The generator may be held up by code of the customer around it, and the next turn
 * may ask the model before it runs again: the conversation must be in order by then.
 */
export class LiveTurn<Message> {
  /** The unit that is being written. */
  unit: Unit<Message> | null = null
  /** A call in the conversation whose tool has not returned. */
  running: { readonly unit: Unit<Message>; readonly part: unknown } | null = null
  /** Requests made, tools run, and how many of those the model was asked again for. */
  hops = 0
  calls = 0
  awaited = 0
  usage: ModelUsage | null = null
  /** For the tools: aborts on an interruption, and when the turn is over. */
  readonly signal: AbortSignal
  readonly #options: LiveTurnOptions<Message>
  readonly #own = new AbortController()
  readonly #started: number
  #opened: number | null = null
  #spoke: number | null = null
  #request: ModelRequest<Message> | null = null
  #over = false
  readonly #onAbort = (): void => this.end()

  constructor(options: LiveTurnOptions<Message>) {
    this.#options = options
    this.signal = options.signal ?? guarded(this.#own.signal)
    this.#started = options.clock.now()
    this.signal.addEventListener('abort', this.#onAbort, { once: true })
  }

  get now(): number {
    return this.#options.clock.now()
  }

  /**
   * Call it right after every `await` and `yield` of the generator: a turn that was cut goes no further. An
   * aborted stream may also end quietly and look finished. Not in a function that the generator waits for:
   * the cut may come between the end of that function and the generator.
   */
  check(): void {
    if (this.#over || this.signal.aborted) throw stopped(this.signal)
  }

  markOpen(): void {
    this.#opened ??= this.now
  }

  markSpeak(): void {
    this.#spoke ??= this.now
  }

  /** Counts one more request to the model, and starts its time. */
  ask(stream: (signal: AbortSignal) => AsyncIterable<ModelChunk>): ModelRequest<Message> {
    this.hops++
    this.#request = new ModelRequest(this, stream)
    return this.#request
  }

  /** A request is over, or was cut. */
  requestOver(work: Omit<Work, 'kind' | 'name'>, usage: ModelUsage | null): void {
    if (usage !== null) this.usage = this.usage?.add(usage) ?? usage
    this.#options.report({ ...work, kind: 'model', name: this.#options.model })
  }

  /** Never waits. The order is that of Python's `finally`. */
  end(): void {
    if (this.#over) return
    this.#over = true
    this.signal.removeEventListener('abort', this.#onAbort)
    this.#request?.end()
    try {
      this.#options.tidy(this)
    } finally {
      this.#log()
      this.#own.abort(abortError('the turn is over'))
    }
  }

  /** Counts and times only, never what was said. */
  #log(): void {
    const { hops, calls, awaited, usage } = this
    const since = (at: number | null): string => (at === null ? 'none' : `${roundHalfEven(at - this.#started)}ms`)
    const did = `hops=${hops} calls=${calls} awaited=${awaited} speechless=${this.#spoke === null ? 'yes' : 'no'}`
    const times = `open=${since(this.#opened)} speak=${since(this.#spoke)} total=${since(this.now)}`
    const cost = usage === null
      ? '— no usage reported'
      : `prompt=${usage.input ?? 0} cached=${usage.cachedInput ?? 0} output=${usage.output ?? 0} thoughts=${usage.reasoning ?? 0}`
    log.info(`turn: model=${this.#options.model} ${did} ${times} ${cost}`)
  }
}

/** One request to the model, with a signal of its own. */
export class ModelRequest<Message> {
  readonly #turn: LiveTurn<Message>
  readonly #controller = new AbortController()
  readonly #stream: (signal: AbortSignal) => AsyncIterable<ModelChunk>
  readonly #started: number
  #iterator: AsyncIterator<ModelChunk> | null = null
  #first: number | null = null
  /** The last count that came: each one is a total. */
  #usage: ModelUsage | null = null
  #over = false

  constructor(turn: LiveTurn<Message>, stream: (signal: AbortSignal) => AsyncIterable<ModelChunk>) {
    this.#turn = turn
    this.#stream = stream
    this.#started = turn.now
  }

  /** The next step of the stream, or null at its end. The first call sends the request, at once. */
  async next(): Promise<ModelChunk | null> {
    this.#iterator ??= this.#stream(guarded(this.#controller.signal))[Symbol.asyncIterator]()
    const step = await raceAbort(this.#turn.signal, this.#iterator.next())
    if (step.done === true) return null
    this.#turn.markOpen()
    this.#first ??= this.#turn.now
    this.#usage = step.value.usage ?? this.#usage
    return step.value
  }

  /** Stops the request if it still runs, and does not wait for the stream to close. */
  end(): void {
    if (this.#over) return
    this.#over = true
    this.#controller.abort(abortError('nobody reads this answer of the model any more'))
    void closeStream(this.#iterator)
    this.#turn.requestOver({ started: this.#started, first: this.#first, counts: (this.#usage ?? new ModelUsage()).counts() }, this.#usage)
  }
}

/** Never rejects: what a stream says when it is closed early is no news. */
async function closeStream(iterator: AsyncIterator<ModelChunk> | null): Promise<void> {
  try {
    await iterator?.return?.()
  } catch (error) {
    log.debug('turn: closing the stream of the model failed', error)
  }
}

/** The error of a wait or a step after the turn was cut. */
export const stopped = (signal: AbortSignal): Error =>
  isAbortError(signal.reason) ? signal.reason : abortError('the turn is over', signal.reason)
