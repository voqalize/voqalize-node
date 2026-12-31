/**
 * One case by itself: a clock that only the runner moves, the settle rule (`settle.ts`), and what goes
 * wrong beside the case's own results, which is never silent. Layers 3, 4 and 5 run their cases in it.
 */
import { FakeClock } from './fake/clock.ts'
import { SETTLE_RULE, Watch, type SettleRule } from './settle.ts'

/** What a runner writes about itself starts with this, in a log. No case expects it, so the judge reports it. */
export const RUNNER = '[runner] '

/** Virtual time after which a session that keeps setting timers counts as hung (as in Go). */
const FAILSAFE_MS = 3_600_000
/** Timers that may fire without time moving before we call it endless. */
const MAX_TIMERS_AT_ONCE = 10_000

export interface BubbleOptions {
  /** Gets what the runner has to say about the step that runs now, without `RUNNER`. */
  readonly trouble: (text: string) => void
  readonly rule?: Readonly<SettleRule> | undefined
  /** Is told of an error that an earlier case left behind. */
  readonly late?: ((text: string) => void) | undefined
}

export class Bubble {
  readonly clock = new FakeClock()
  #watch: Watch
  #trouble: (text: string) => void

  constructor(watch: Watch, trouble: (text: string) => void) {
    this.#watch = watch
    this.#trouble = trouble
  }

  /** Something visible happened. */
  touch(): void {
    this.#watch.touch()
  }

  /** Settles, firing the timers that are due already. */
  async settle(): Promise<void> {
    for (let fired = 0; ; fired++) {
      await this.#watch.settled()
      for (const problem of this.#watch.problems.splice(0)) this.#trouble(problem)
      this.#watch.touch()
      if (!this.clock.fireNext()) {
        const due = this.clock.nextDue()
        if (due !== null && due <= this.clock.now()) throw new Error('a timer of the fake clock is due and does not fire')
        return
      }
      if (fired >= MAX_TIMERS_AT_ONCE) throw new Error('the session keeps setting timers that are due at once')
    }
  }

  /** Moves the clock, firing each timer at its own time and settling after each. */
  async advance(ms: number): Promise<void> {
    const target = this.clock.now() + ms
    for (let due = this.clock.nextDue(); due !== null && due <= target; due = this.clock.nextDue()) {
      this.clock.moveTo(due)
      await this.settle()
    }
    this.clock.moveTo(target)
    await this.settle()
  }

  /** Lets time run, from timer to timer, until `over`, or until nothing is left that could change it. */
  async runOut(over: () => boolean): Promise<void> {
    const limit = this.clock.now() + FAILSAFE_MS
    for (let due = this.clock.nextDue(); !over() && due !== null && due <= limit; due = this.clock.nextDue()) {
      this.clock.moveTo(due)
      await this.settle()
    }
  }
}

/** Runs `fn` in a bubble of its own. False when it threw, which `trouble` has been told. */
export async function inBubble(options: BubbleOptions, fn: (bubble: Bubble) => Promise<void>): Promise<boolean> {
  const { trouble, rule = SETTLE_RULE, late = (text) => void process.stderr.write(`${text}\n`) } = options
  const watch = new Watch(rule)
  const restore = catchStrayErrors(watch, trouble, late)
  watch.start()
  try {
    await watch.run(() => fn(new Bubble(watch, trouble)))
    return true
  } catch (error) {
    trouble(describe(error))
    return false
  } finally {
    watch.stop()
    restore()
  }
}

export const describe = (error: unknown): string => (error instanceof Error ? `${error.name}: ${error.message}` : String(error))

/**
 * Takes the process's handlers for stray errors while a case runs. One from an earlier case's
 * leftovers belongs to no step: that case has its result already. `late` gets it.
 */
function catchStrayErrors(watch: Watch, trouble: (text: string) => void, late: (text: string) => void): () => void {
  const undo: (() => void)[] = []
  for (const event of ['unhandledRejection', 'uncaughtException'] as const) {
    const before = process.rawListeners(event) as NodeJS.UncaughtExceptionListener[]
    const listener = (error: unknown): void => {
      const by = Watch.current()
      if (by !== undefined && by !== watch) late(`late ${event} from an earlier case: ${describe(error)}`)
      else {
        watch.touch()
        trouble(`${event}: ${describe(error)}`)
      }
    }
    process.removeAllListeners(event)
    process.on(event, listener)
    undo.push(() => {
      process.off(event, listener)
      for (const l of before) process.on(event, l)
    })
  }
  return () => undo.forEach((f) => f())
}
