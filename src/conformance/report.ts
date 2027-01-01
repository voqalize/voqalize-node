import type { Clock } from '../internal/clock.ts'
import { handled } from '../internal/promises.ts'
import { pyStrip } from '../internal/py-space.ts'
import { attempt, errorMessage, stackOf } from '../internal/safe-text.ts'
import { systemClock } from '../internal/system-clock.ts'
import { SAY_PREFIX } from './reference.ts'
import { CATALOG, ScenarioContext, type Scenario, type ScenarioInternals } from './scenarios.ts'

/** What the run asks a brain to say. Only one that knows the reference brain's words says exactly this. */
const PROBE_WORD = 'conformance-probe'

const NEEDS_GRAMMAR = 'needs the reference command grammar'
const NO_GRAMMAR = `${NEEDS_GRAMMAR} — this brain answered the probe with its own words, which is what any real brain does`
const GRAMMAR_OFF = `${NEEDS_GRAMMAR} (--no-reference)`
const AUTH_OFF = 'needs token verification (--no-auth)'

/** How one scenario went. */
export interface ScenarioResult {
  readonly name: string
  readonly description: string
  readonly passed: boolean
  /** How long it took. */
  readonly durationMs: number
  /** What went wrong, or null. */
  readonly error: string | null
  /** Where it went wrong, or null. */
  readonly traceback: string | null
  /** Whether it was left out. It then neither passed nor failed. */
  readonly skipped: boolean
  /** Why it was left out, or null. */
  readonly skipReason: string | null
}

/** How a run went. */
export class Report {
  readonly results: ScenarioResult[]

  constructor(results: ScenarioResult[] = []) {
    this.results = results
  }

  /** Whether nothing failed. Look at `skipped` too: those scenarios proved nothing. */
  get ok(): boolean {
    return this.failed === 0
  }

  /** How many passed. */
  get passed(): number {
    return this.results.filter((result) => result.passed && !result.skipped).length
  }

  /** How many failed. */
  get failed(): number {
    return this.results.filter((result) => !result.passed && !result.skipped).length
  }

  /** How many were left out. */
  get skipped(): number {
    return this.results.filter((result) => result.skipped).length
  }

  /** The run as text, one line per scenario and a verdict that says what was left out. */
  summary(): string {
    const { ok, passed, failed, skipped } = this
    const lines = this.results.flatMap((result) => {
      const mark = result.skipped ? 'SKIP' : result.passed ? 'PASS' : 'FAIL'
      const time = result.skipped ? '' : ` (${result.durationMs.toFixed(0)} ms)`
      const line = `  [${mark}] ${result.name.padEnd(28)}${time}`.trimEnd()
      return mark === 'FAIL' && result.error ? [line, `         → ${result.error}`] : [line]
    })
    // One reason holds for many scenarios. On each line it would bury the failures.
    const reasons = Map.groupBy(this.results.filter((result) => result.skipped && result.skipReason), (result) => result.skipReason)
    if (reasons.size > 0) lines.push('')
    for (const [reason, { length }] of reasons) lines.push(`  ${length} skipped: ${reason}`)

    const counts = `${passed} passed, ${failed} failed${skipped > 0 ? `, ${skipped} skipped` : ''}`
    // People quote this line, so it says itself when it does not speak for all scenarios.
    const verdict = !ok ? 'NON-CONFORMANT'
      : skipped > 0 ? `CONFORMANT on what ran (${passed} of ${this.results.length} scenarios; see the skips above)`
        : 'CONFORMANT'
    return [...lines, '', `  ${counts} — ${verdict}`].join('\n')
  }
}

/** The options of `runSuite`. */
export interface RunSuiteOptions {
  /** The key to sign tokens with, as PEM text. Null sends none, for a brain with `allowUnverified`. */
  readonly privateKeyPem: string | null
  /**
   * Whether to run the scenarios that need the reference brain's words. By default the run asks the
   * brain whether it knows them.
   */
  readonly includeReference?: boolean | undefined
  /** Whether to run the scenarios about tokens, true by default. */
  readonly includeAuth?: boolean | undefined
  /** The names of the only scenarios to run. One that does not exist, or no name at all, is a `RangeError`, before anything runs. */
  readonly only?: readonly string[] | undefined
  /** How long to wait for the brain each time, 5000 by default. */
  readonly defaultTimeoutMs?: number | undefined
  /** The agent to call as, `'agent_conformance'` by default. */
  readonly agentId?: string | undefined
}

/**
 * Runs the scenarios against a brain. When the brain sends something that nobody can read before the first one, while it
 * is asked whether it knows the reference brain's words, the report begins with a failure named `(probe)`. For your CI:
 * `const report = await runSuite(url, { privateKeyPem }); assert(report.ok, report.summary())`.
 */
export function runSuite(brainUrl: string, options: RunSuiteOptions): Promise<Report> {
  return runSuiteWith(brainUrl, options, { clock: systemClock })
}

/** The same with a clock, for the tests. @internal */
export function runSuiteWith(brainUrl: string, options: RunSuiteOptions, internals: ScenarioInternals): Promise<Report> {
  return handled(run(brainUrl, options, internals))
}

/** Throws for a name that no scenario has, and for a list without a name: a run of nothing would seem to have found nothing wrong. @internal */
export function checkNames(only: readonly string[] | undefined): void {
  const names = CATALOG.map(({ name }) => name)
  if (only === undefined) return
  if (only.length === 0) throw new RangeError(`only names no scenario to run: leave it out to run them all, or name some of ${names.join(', ')}`)
  const unknown = [...only].filter((name) => !names.includes(name))
  if (unknown.length === 0) return
  throw new RangeError(`there is no scenario ${unknown.map((name) => `'${name}'`).join(', ')}, only: ${names.join(', ')}`)
}

async function run(brainUrl: string, options: RunSuiteOptions, internals: ScenarioInternals): Promise<Report> {
  const { includeAuth = true, only } = options
  checkNames(only)
  // A new one for each scenario, so that nothing of one is left for the next.
  const context = (): ScenarioContext => ScenarioContext.withInternals(brainUrl, options, internals)
  const selected = CATALOG.filter(({ name }) => only === undefined || only.includes(name))
  const needsProbe = options.includeReference === undefined && selected.some((scenario) => scenario.requiresReference)
  const { noReference, violation } = needsProbe ? await probe(context(), internals.clock)
    : { noReference: options.includeReference === true ? null : GRAMMAR_OFF, violation: null }

  const report = new Report(violation === null ? [] : [violation])
  for (const scenario of selected) {
    const skipReason = scenario.requiresReference && noReference !== null ? noReference
      : scenario.tags.includes('auth') && !includeAuth ? AUTH_OFF
        : null
    report.results.push(skipReason === null ? await runScenario(scenario, context(), internals.clock) : skippedResult(scenario, skipReason))
  }
  return report
}

const skippedResult = ({ name, description }: Scenario, skipReason: string): ScenarioResult =>
  ({ name, description, passed: false, durationMs: 0, error: null, traceback: null, skipped: true, skipReason })

/** Never rejects: whatever goes wrong is the scenario's failure. */
async function runScenario(scenario: Scenario, context: ScenarioContext, clock: Clock): Promise<ScenarioResult> {
  const { name, description } = scenario
  const began = clock.now()
  const result = (error: unknown): ScenarioResult => ({
    name,
    description,
    passed: error === null,
    durationMs: clock.now() - began,
    error: error === null ? null : `${nameOf(error)}: ${errorMessage(error)}`,
    traceback: error === null ? null : stackOf(error),
    skipped: false,
    skipReason: null,
  })
  let failure: ScenarioResult | null = null
  try {
    await scenario.run(context)
  } catch (error) {
    failure = result(error ?? new Error('unknown error'))
  }
  try {
    await context.close()
  } catch (error) {
    // Something that nobody can read came at the very end. Python's whole run dies of this.
    failure ??= result(error)
  }
  return failure ?? result(null)
}

const nameOf = (error: unknown): string => attempt(() => (error instanceof Error ? error.name : typeof error), 'Error')

/** The name of the question in a report. It is there only when the brain broke a rule of the wire in it. */
const PROBE = '(probe)'

interface Probe {
  /** Null when the brain knows the reference brain's words, or else why the scenarios that need them are left out. */
  readonly noReference: string | null
  /** The brain sent something that nobody can read. */
  readonly violation: ScenarioResult | null
}

/**
 * Asks the brain to say a word. A call that fails counts as a no: this accuses nobody, and the other scenarios report
 * it properly. A message that nobody can read may come here only, and it is a fault wherever it comes.
 */
async function probe(context: ScenarioContext, clock: Clock): Promise<Probe> {
  let noReference: string | null = NO_GRAMMAR
  const run = async (): Promise<void> => {
    const driver = await context.connect()
    await driver.startSession()
    const turn = await driver.userSays(`${SAY_PREFIX}${PROBE_WORD}`)
    if (pyStrip(turn.text) === PROBE_WORD) noReference = null
  }
  const asked = { name: PROBE, description: 'Whether the brain knows the words of the reference brain.', run, requiresReference: false, tags: [] }
  const result = await runScenario(asked, context, clock)
  if (!result.error?.startsWith('ConformanceError:')) return { noReference, violation: null }
  return { noReference: noReference === null ? null : `${NEEDS_GRAMMAR} — the probe for it failed, see ${PROBE}`, violation: result }
}
