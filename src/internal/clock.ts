/**
 * Time, as the SDK sees it. SDK code never calls `Date.now()`, `performance.now()` or `setTimeout`,
 * and never uses `timers/promises` or `AbortSignal.timeout`: test tools cannot fake those reliably.
 * It takes a `Clock` instead, so a test decides when time passes.
 */
export interface Clock {
  /** Monotonic milliseconds, for durations and deadlines. May be fractional. */
  now(): number
  /** Milliseconds since the Unix epoch. Only for comparing with a time someone else wrote (a token). */
  wall(): number
  /** Runs `fn` once, `ms` from now, never synchronously. */
  setTimer(fn: () => void, ms: number): Timer
}

export interface Timer {
  /** Stops the timer. Safe to call after it fired, and more than once. */
  cancel(): void
}
