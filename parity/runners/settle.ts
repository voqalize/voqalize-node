/**
 * When has a session settled? Python's event loop can say "no callback is ready" and Go's test
 * bubble can say "everything is blocked". Node has no such call, so this builds one.
 *
 * THE RULE. A session is settled when three event-loop rounds in a row (`setImmediate`) passed in
 * which nothing it started ran, was started, or was still outstanding.
 *
 * Why it is enough:
 * - Promises never cross a round. Node empties the microtask and nextTick queues completely before
 *   the next round begins, so a chain of any length is over when our own `setImmediate` runs.
 * - Everything that can start work in a LATER round is an "async resource", and `node:async_hooks`
 *   reports each one when it is made and when it is done with: a `setImmediate`, a file read, a
 *   DNS lookup, a thread-pool job (`crypto.scrypt`, zlib), a message port, a socket. While one is
 *   outstanding the session is not settled, however many quiet rounds go by. So a producer that
 *   yields through `setImmediate` a hundred times without a visible effect is waited for, and so
 *   is a slow thread-pool job. Counting quiet rounds alone cannot do that.
 *
 * What it does not promise, or cannot see:
 * - It waits for real I/O and thread-pool work, but the ORDER in which two such jobs finish is up
 *   to the machine. A case must not depend on it.
 * - A real timer (`setTimeout`, `AbortSignal.timeout`) is not waited for: time moves only through
 *   the fake clock. It is reported as a problem instead (`Watch.problems`), because SDK code must
 *   take a `Clock`.
 * - Under vitest, work that lost its async context is not seen (`SettleRule.countUnowned`). The
 *   command `node parity/runners/frames.ts` has the process to itself and does see it.
 * - V8's own background tasks are not async resources: `WebAssembly.compile`, `Atomics.waitAsync`,
 *   `FinalizationRegistry`. Nor is a native addon that uses none of Node's interfaces. Work hidden
 *   there looks like a session that waits for ever. No code under test uses them.
 * - Something that never becomes quiet (an endless `setImmediate` loop, a socket left open) is an
 *   error after a limit, never a guess. A loop of microtasks never lets go of the thread, so no
 *   rule inside the process can notice it; `settle-guard.ts` stops the process and names the case.
 */
import { AsyncLocalStorage, AsyncResource, createHook, type AsyncHook } from 'node:async_hooks'

export interface SettleRule {
  /** Rounds in a row in which nothing happened. */
  quietRounds: number
  /**
   * Whether to follow async resources. False leaves the naive rule, "nothing visible happened for
   * a few rounds" (`touch()`), and exists only to prove that the tests notice it is too weak.
   */
  watchWork: boolean
  /**
   * Whether work whose owner is unknown counts as the session's. It must: code that lost its async
   * context must not hide. The one exception is a process we share with vitest, whose reporter starts
   * timers and writes of its own at any moment; there, unowned work is nearly always vitest's.
   */
  countUnowned: boolean
}

export const SETTLE_RULE: Readonly<SettleRule> = {
  quietRounds: 3,
  watchWork: true,
  countUnowned: process.env['VITEST'] === undefined,
}

/** Rounds with nothing but `setImmediate` work before we call it endless. */
const MAX_BUSY_ROUNDS = 20_000
/** Real time we wait for I/O and thread-pool work. Only a failure ever takes this long. */
const MAX_REAL_WAIT_MS = 20_000

/** The session never became quiet. */
export class SettleError extends Error {
  override name = 'SettleError'
}

/** Open for as long as their owner keeps them; anything done with one is a resource of its own. */
const PASSIVE = new Set(['FILEHANDLE', 'DIRHANDLE'])

/** Which `Watch` the running code belongs to. Follows `await`, callbacks and timers. */
const owner = new AsyncLocalStorage<Watch>()

/**
 * Follows the async work of one session, from `start()` to `stop()`. One at a time per process.
 * For work with no known owner see `SettleRule.countUnowned`.
 */
export class Watch {
  readonly rule: Readonly<SettleRule>
  /** What went wrong beside the session's own results. */
  readonly problems: string[] = []
  #outstanding = new Map<number, string>()
  #events = 0
  #ownRound = false
  #hook: AsyncHook

  constructor(rule: Readonly<SettleRule> = SETTLE_RULE) {
    this.rule = rule
    const started = (id: number, type: string, _trigger: number, resource: object): void => {
      if (this.#ownRound) return
      const by = owner.getStore()
      if (by === undefined ? !rule.countUnowned : by !== this) return // vitest's, or an earlier session's
      if (type === 'Timeout') {
        this.problems.push(`a real timer was started${callSite()}: time must come from the Clock`)
        return
      }
      if (!rule.watchWork) return
      this.#events++
      // An AsyncResource made in JavaScript (`AsyncLocalStorage.bind`, a library's pool) carries a
      // context and lives until it is collected. The work under it is a resource of its own.
      if (!PASSIVE.has(type) && !(resource instanceof AsyncResource)) this.#outstanding.set(id, type)
    }
    const ran = (id: number): void => {
      if (this.#outstanding.has(id)) this.#events++
    }
    this.#hook = createHook({
      init: started,
      before: ran,
      destroy: (id) => {
        ran(id)
        this.#outstanding.delete(id)
      },
      trackPromises: false, // promises cannot outlive a round, see above
    })
  }

  /** The session the running code belongs to, also from an 'unhandledRejection' listener. */
  static current(): Watch | undefined {
    return owner.getStore()
  }

  start(): void {
    this.#hook.enable()
  }

  stop(): void {
    this.#hook.disable()
    this.#outstanding.clear()
  }

  /** Runs `fn` as the session's code. */
  run<T>(fn: () => T): T {
    return owner.run(this, fn)
  }

  /** Something visible happened: a frame, a log entry, a fake timer. */
  touch(): void {
    this.#events++
  }

  /** Resolves once the session is settled; rejects with a `SettleError` if it never is. */
  async settled(): Promise<void> {
    let quiet = 0
    let busyRounds = 0
    let waitingSince: number | undefined
    while (quiet < this.rule.quietRounds) {
      const before = this.#events
      await this.#round()
      if (this.#outstanding.size === 0 && this.#events === before) {
        quiet++
        continue
      }
      quiet = 0
      if (this.#waitsForRealWork()) {
        waitingSince ??= performance.now()
        if (performance.now() - waitingSince > MAX_REAL_WAIT_MS) this.#giveUp()
      } else {
        waitingSince = undefined
        if (++busyRounds > MAX_BUSY_ROUNDS) this.#giveUp()
      }
    }
  }

  #round(): Promise<void> {
    return new Promise((resolve) => {
      this.#ownRound = true
      setImmediate(resolve)
      this.#ownRound = false
    })
  }

  #waitsForRealWork(): boolean {
    for (const type of this.#outstanding.values()) if (type !== 'Immediate') return true
    return false
  }

  #giveUp(): never {
    const counts = new Map<string, number>()
    for (const type of this.#outstanding.values()) counts.set(type, (counts.get(type) ?? 0) + 1)
    const left = [...counts].map(([type, n]) => `${n} ${type}`).join(', ')
    throw new SettleError(`the session never became quiet; still outstanding: ${left || 'nothing we can name'}`)
  }
}

/** ` (file.ts:12)`, the nearest caller that is neither Node nor this file. */
function callSite(): string {
  const frame = new Error().stack?.split('\n').find((line) => /\.[cm]?[jt]s:\d+/.test(line) && !/node:|settle\.ts/.test(line))
  const where = frame?.match(/([^/\\(]+:\d+):\d+\)?$/)?.[1]
  return where === undefined ? '' : ` (${where})`
}
