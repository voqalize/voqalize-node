import type { Clock } from '../internal/clock.ts'

/** Waits on the clock, or until the signal aborts, which it has not yet. No timer stays behind. */
export function sleepOn(clock: Clock, ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const over = (): void => {
      timer.cancel()
      signal.removeEventListener('abort', over)
      resolve()
    }
    const timer = clock.setTimer(over, ms)
    signal.addEventListener('abort', over, { once: true })
  })
}
