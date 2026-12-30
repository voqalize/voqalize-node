/** One turn: its controller, and the generator stepped by hand. */
import type { Speaking, Speech, Turn } from '../events.ts'
import type { CallContext } from './context.ts'
import { notImplemented } from './not-implemented.ts'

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

export class TurnRun {
  readonly turnId: number

  constructor(options: TurnRunOptions) {
    this.turnId = options.turnId
    notImplemented('TurnRun', 1)
  }

  /** Aborts on a cut, and at the end of the turn once the generator has finished, `finally` included. */
  get signal(): AbortSignal {
    return notImplemented('TurnRun.signal', 1)
  }

  /**
   * Calls the callback and drives it. The first part runs at once, so turns and app messages start
   * in the order they arrived. Settles when the generator has finished. Never rejects.
   */
  start(): Promise<void> {
    return notImplemented('TurnRun.start', 1)
  }

  /**
   * Ends the turn now. In one step: marks it cut, aborts the signal, calls `return()` without
   * waiting for it, and calls `onSettled('cut')`. Nothing it yields afterwards is looked at. Does
   * nothing the second time.
   */
  cut(): void {
    notImplemented('TurnRun.cut', 1)
  }
}

/** `Turn.race`, also for waits of the SDK itself: rejects with an `AbortError` when `signal` aborts. */
export function raceAbort<T>(_signal: AbortSignal, _work: PromiseLike<T>): Promise<T> {
  return notImplemented('raceAbort', 1)
}

/** An error named `AbortError`, as every wait that was cut rejects with. */
export function abortError(message: string, cause?: unknown): Error {
  const error = new Error(message, cause === undefined ? undefined : { cause })
  error.name = 'AbortError'
  return error
}
