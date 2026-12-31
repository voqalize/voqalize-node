/** A limit on the silence of a stream, for a package whose own timeout ends when the answer begins. */
import type { Clock } from '../internal/clock.ts'
import { handled } from '../internal/promises.ts'

/** The longest that a timer of Node waits. It fires at once for more. */
const LONGEST_TIMER = 2 ** 31 - 1

export interface QuietLimit {
  /** How long one step may take. Infinity, or more than a timer can wait, is no limit. */
  readonly ms: number
  readonly clock: Clock
  /** What to throw when the stream stood still. */
  readonly quietError: () => Error
}

/**
 * The steps of `stream`. Throws when one takes longer than the limit. Only the wait for the stream counts, never
 * the time that the reader takes between two steps.
 */
export async function* limitQuiet<T>(stream: AsyncIterable<T>, { ms, clock, quietError }: QuietLimit): AsyncGenerator<T, void, void> {
  const iterator = stream[Symbol.asyncIterator]()
  let isOver = false
  try {
    while (true) {
      const step = await within(iterator.next())
      if (step.done === true) {
        isOver = true
        return
      }
      yield step.value
    }
  } catch (error) {
    isOver = true
    throw error
  } finally {
    // The reader left early.
    if (!isOver) await iterator.return?.()
  }

  function within(next: Promise<IteratorResult<T>>): Promise<IteratorResult<T>> {
    if (!(ms <= LONGEST_TIMER)) return next
    // What the stream says after the limit is no news.
    handled(next)
    const quiet = Promise.withResolvers<never>()
    const due = clock.now() + ms
    const stop = (): void => {
      quiet.reject(quietError())
      // Not waited for: a stream that stands still may never close.
      handled((async () => iterator.return?.())())
    }
    let timer = clock.setTimer(() => {
      // Late, so it was the process that stood still. What came meanwhile is not read yet: the stream gets that time
      // back, once. Python's timeout does not fail such a turn either.
      const late = clock.now() - due
      if (late > 0) timer = clock.setTimer(stop, Math.min(late, ms))
      else stop()
    }, ms)
    return Promise.race([next, quiet.promise]).finally(() => timer.cancel())
  }
}
