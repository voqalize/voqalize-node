/** A `Clock` that moves only when the case says so. */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Clock, Timer } from '../../../src/internal/clock.ts'

interface Entry {
  due: number
  /** Timers due at the same moment fire in the order they were set. */
  order: number
  fire: () => void
}

/** `wall()` when `now()` is 0: 2026-01-01T00:00:00Z. */
export const FAKE_EPOCH_MS = Date.UTC(2026, 0, 1)

export class FakeClock implements Clock {
  #now = 0
  #order = 0
  #timers = new Set<Entry>()

  now(): number {
    return this.#now
  }

  wall(): number {
    return FAKE_EPOCH_MS + this.#now
  }

  setTimer(fn: () => void, ms: number): Timer {
    if (!Number.isFinite(ms)) throw new RangeError(`setTimer: ${ms} is not a number of milliseconds`)
    // Like a real timer, the callback runs in the async context that set it.
    const entry: Entry = { due: this.#now + Math.max(0, ms), order: this.#order++, fire: AsyncLocalStorage.bind(fn) }
    this.#timers.add(entry)
    return { cancel: () => void this.#timers.delete(entry) }
  }

  /** When the next timer is due, or null when none is set. */
  nextDue(): number | null {
    return this.#next()?.due ?? null
  }

  /** Moves the time forward without firing anything. */
  moveTo(now: number): void {
    this.#now = Math.max(this.#now, now)
  }

  /** Fires the next timer if it is due by now. An error it throws is the caller's. */
  fireNext(): boolean {
    const next = this.#next()
    if (next === undefined || next.due > this.#now) return false
    this.#timers.delete(next)
    next.fire()
    return true
  }

  /**
   * Moves to the next timer that is due by `until` and fires it. False when there is none. A clock that
   * does not fire is an error here: a loop over this would never end.
   */
  fireBy(until: number): boolean {
    const due = this.nextDue()
    if (due === null || due > until) return false
    this.moveTo(due)
    if (!this.fireNext()) throw new Error('a timer of the fake clock is due and does not fire')
    return true
  }

  #next(): Entry | undefined {
    let first: Entry | undefined
    for (const t of this.#timers) {
      if (first === undefined || t.due < first.due || (t.due === first.due && t.order < first.order)) first = t
    }
    return first
  }
}
