import { notImplemented } from '../internal/not-implemented.ts'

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
    return notImplemented('Report.summary', 3)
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
  /** The names of the only scenarios to run. */
  readonly only?: readonly string[] | undefined
  /** How long to wait for the brain each time, 5000 by default. */
  readonly defaultTimeoutMs?: number | undefined
  /** The agent to call as, `'agent_conformance'` by default. */
  readonly agentId?: string | undefined
}

/**
 * Runs the scenarios against a brain. For your CI:
 * `const report = await runSuite(url, { privateKeyPem }); assert(report.ok, report.summary())`.
 */
export function runSuite(_brainUrl: string, _options: RunSuiteOptions): Promise<Report> {
  return notImplemented('runSuite', 3)
}
