/** What a run prints, against Python's words, and how it chooses what to run. */
import { afterEach, beforeEach, expect, test } from 'vitest'
import * as checks from '../../src/conformance/checks.ts'
import { SpeechObs, Turn, type VoqalizeDriver } from '../../src/conformance/driver.ts'
import { CATALOG, Report } from '../../src/conformance/index.ts'
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type Speech } from '../../src/index.ts'
import { InterruptionFrame } from '../../src/wire/frames.ts'
import { suiteAgainst, type BrainUnderTest } from '../support/kit.ts'
import { python } from '../support/kit-texts.ts'
import { captureLogs } from '../support/session.ts'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => void (logs = captureLogs()))
afterEach(() => logs.stop())

test("the catalog is Python's: names, descriptions, flags, groups and order", () => {
  expect(CATALOG.map(({ run: _, ...rest }) => rest)).toEqual(python.catalog)
})

test("a report reads as Python's", () => {
  expect(python.reports.length).toBeGreaterThan(4)
  for (const { results, summary } of python.reports) {
    const report = new Report(results.map((row) => ({
      name: row.name, description: 'd', passed: row.passed, durationMs: row.duration_s * 1000, error: row.error ?? null, traceback: null,
      skipped: row.skipped ?? false, skipReason: row.skip_reason ?? null,
    })))
    expect(report.summary()).toBe(summary)
  }
})

const turn = (turnId: number, ...units: [speechId: number, ended: boolean, texts: string[]][]): Turn => new Turn({
  turnId,
  units: units.map(([speechId, ended, texts]) => new SpeechObs({ speechId, startedMs: 0, ended, texts })),
  completed: units.length > 0 && units.every(([, ended]) => ended),
})

test("the checks say what Python's say", () => {
  const driver = { turns: new Map(), log: [] } as unknown as VoqalizeDriver
  const echo = { log: [{ frame: new InterruptionFrame({ throughTurn: 2n }), atMs: 0 }] } as unknown as VoqalizeDriver
  const failing: Record<string, () => void> = {
    open: () => checks.checkBracketsClosed(turn(2, [3, true, []], [4, false, []])),
    incomplete: () => checks.checkCompleted(turn(2)),
    wordless: () => checks.checkSpoke(turn(2, [3, true, []])),
    first: () => checks.checkSpeechIdsMonotonic(turn(2, [0, true, []])),
    unbound: () => checks.checkBoundToTurn(driver, turn(2)),
    noGreeting: () => checks.checkGreeting(null),
    greetingTurn: () => checks.checkGreeting(turn(7, [1, true, ['hi']])),
    echo: () => checks.checkWatermarkNotEchoed(echo),
  }
  expect(Object.keys(failing)).toEqual(Object.keys(python.checks))
  for (const [name, check] of Object.entries(failing)) {
    expect(check, name).toThrow(expect.objectContaining({ name: 'ConformanceError', message: python.checks[name] }) as Error)
  }
})

test('the ids of speech must go up', () => {
  const ids = (...of: number[]) => () => checks.checkSpeechIdsMonotonic(turn(2, ...of.map((id): [number, boolean, string[]] => [id, true, []])))
  for (const good of [ids(), ids(1), ids(4, 5, 9)]) expect(good).not.toThrow()
  expect(ids(2, 2)).toThrow('turn 2: speech ids [2,2] are not strictly increasing / unique')
  expect(ids(3, 2)).toThrow('turn 2: speech ids [3,2] are not strictly increasing / unique')
})

// ─── What runs ───────────────────────────────────────────────────────────────

/** Greets and answers in its own words, as a brain of a customer does. */
class PlainBrain extends Brain {
  override greet(): string {
    return 'Hi.'
  }
  override async *onUserMessage(): AsyncGenerator<Speech, void, void> {
    yield new SpeechStart()
    yield new SpeechChunk('That is everything I have to say.')
    yield new SpeechEnd()
  }
}
const plain: BrainUnderTest = { brain: () => new PlainBrain() }
const WIRE = ['greeting', 'single_turn', 'multi_turn', 'reject_bad_token']
/** Counts the calls that were opened. */
const counted = (under: BrainUnderTest): BrainUnderTest & { calls: number } => {
  const counting = { ...under, calls: 0, tap: () => ({ opened: () => void counting.calls++ }) }
  return counting
}
const ran = (report: Report): string[] => report.results.filter(({ skipped }) => !skipped).map(({ name }) => name)

test('without a word it asks the brain once, and leaves out what the brain cannot know', async () => {
  const under = counted(plain)
  const { report } = await suiteAgainst(under)
  expect(ran(report)).toEqual(WIRE)
  expect(under.calls).toBe(1 + 3) // the question, and all but the call with the bad token
  expect(report).toMatchObject({ ok: true, passed: 4, failed: 0, skipped: 13 })
  expect(new Set(report.results.map(({ skipReason }) => skipReason))).toEqual(new Set([null, python.skips.noGrammar]))
  expect(report.results[3]).toEqual({
    name: 'two_units_one_turn', description: CATALOG[3]!.description, passed: false, durationMs: 0, error: null, traceback: null,
    skipped: true, skipReason: python.skips.noGrammar,
  })
})

test('it does not ask when it was told, nor when no scenario needs to know', async () => {
  for (const options of [{ includeReference: false }, { only: ['greeting'] }]) {
    const under = counted(plain)
    const { report } = await suiteAgainst(under, options)
    expect(under.calls).toBe(ran(report).filter((name) => name !== 'reject_bad_token').length)
  }
  const { report } = await suiteAgainst(plain, { includeReference: false })
  expect(report.results[3]!.skipReason).toBe(python.skips.grammarOff)
})

test('told to, it runs them all against a brain that does not know the words', async () => {
  const { report } = await suiteAgainst(plain, { includeReference: true })
  expect(report).toMatchObject({ skipped: 0, ok: false })
  expect(report.failed).toBeGreaterThan(8)
})

test('without the scenarios about tokens', async () => {
  const { report } = await suiteAgainst({}, { includeAuth: false })
  expect(report).toMatchObject({ ok: true, passed: 16, skipped: 1 })
  expect(report.results[7]).toMatchObject({ name: 'reject_bad_token', skipped: true, skipReason: python.skips.authOff })
})

test('only some, in the order of the catalog, and a name that nobody knows is refused before any call', async () => {
  const names = async (only: string[]) => (await suiteAgainst({}, { only })).report.results.map(({ name }) => name)
  expect(await names(['user_idle', 'greeting'])).toEqual(['greeting', 'user_idle'])
  const under = counted({})
  const refused = suiteAgainst(under, { only: ['greeting', 'greting'] })
  await expect(refused).rejects.toMatchObject({
    name: 'RangeError', message: `there is no scenario 'greting', only: ${python.catalog.map(({ name }) => name).join(', ')}`,
  })
  // A list that a program made, and that came out empty. Python runs nothing and reports CONFORMANT.
  await expect(suiteAgainst(under, { only: [] })).rejects.toMatchObject({
    name: 'RangeError', message: expect.stringMatching(/^only names no scenario to run: .* greeting, .* app_message_never_speaks$/),
  })
  expect(under.calls).toBe(0)
})

test('the time limit is the one that was given', async () => {
  const silent: BrainUnderTest = { tap: () => ({ fromKit: () => [] }) }
  const times = async (defaultTimeoutMs?: number) =>
    (await suiteAgainst(silent, { only: ['single_turn'], includeReference: false, defaultTimeoutMs })).report.results[0]!.durationMs
  // The greeting has a limit of its own, 3 s, and at the end the quiet.
  expect(await times()).toBe(3_000 + 5_000 + 250)
  expect(await times(100)).toBe(3_000 + 100 + 250)
})

test('a call is for the agent that was named, and signed with the key', async () => {
  const { report } = await suiteAgainst({}, { only: ['greeting'], privateKeyPem: 'no key' })
  expect(report.results[0]!.error).toBe('TypeError: privateKeyPem must be a private key as PEM text, without a password')
  const none = await suiteAgainst({}, { only: ['greeting'], privateKeyPem: null })
  expect(none.report.results[0]!.error).toContain('received 4000 (private use) unauthorized')
})

test('rubbish that comes only as the answer to the question fails the run, as in Python, and the report says so', async () => {
  const under: BrainUnderTest = { ...plain, tap: () => {
    let asked = false
    return {
      fromKit: (f) => (asked ||= f.frame === 'UserMessageFrame' && f.text.startsWith('say '), [f]),
      fromBrain: (f) => (asked ? [Uint8Array.of(0xff)] : [f]),
    }
  } }
  const { report } = await suiteAgainst(under)
  expect(ran(report)).toEqual(['(probe)', ...WIRE])
  expect(report).toMatchObject({ ok: false, failed: 1, passed: 4, skipped: 13 })
  expect(report.results[0]!.error).toMatch(/^ConformanceError: the brain sent something that is no message of the wire/)
  expect(report.results[4]!.skipReason).toBe('needs the reference command grammar — the probe for it failed, see (probe)')
  expect(report.summary()).toContain('NON-CONFORMANT')
})

test('rubbish behind the right answer fails the run too, and the scenarios that need the words still run', async () => {
  const under: BrainUnderTest = { tap: (line) => {
    let asked = false
    return { fromKit: (f) => {
      if (asked && f.frame === 'FinalizeFrame') line.toKit(Uint8Array.of(0xff))
      asked ||= f.frame === 'UserMessageFrame' && f.text === 'say conformance-probe'
      return [f]
    } }
  } }
  const { report } = await suiteAgainst(under)
  expect(report).toMatchObject({ ok: false, failed: 1, passed: 17, skipped: 0 })
  expect(report.results[0]).toMatchObject({ name: '(probe)', passed: false })
})

test('a brain that is gone when it is asked is reported by the other scenarios', async () => {
  const { report } = await suiteAgainst({ tap: (line) => ({ opened: () => line.hangUp(1013) }) })
  expect(report).toMatchObject({ ok: false, skipped: 13, failed: 3 }) // the bad token is refused before
  expect(report.results[3]!.skipReason).toBe(python.skips.noGrammar)
})
