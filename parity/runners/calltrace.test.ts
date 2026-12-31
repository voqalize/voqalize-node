/** What is taken out of a trace before two runs are compared, and what must stay. */
import { expect, test } from 'vitest'
import { compare, readRun, readVerdicts, startServer, type Run } from './calls.ts'
import { firstDifference, Keys, normalize, readTrace, type Normalized } from './calltrace.ts'

interface Varies {
  session: string
  kid: string
  at: number
  speech: number
  ms: number
}
const ONE: Varies = { session: 'conf-a', kid: 'k1', at: 1000, speech: 1, ms: 5 }

/** One connection as the relay writes it, for the values that differ from run to run. */
function events(v: Varies): Record<string, unknown>[] {
  const frame = (dir: string, name: string, fields: object) => ({ kind: 'frame', dir, frame: name, fields })
  return [
    {
      kind: 'open', dir: 'd2b', path: '/', query: { session_id: v.session },
      auth: { scheme: 'bearer', header: { kid: v.kid }, claims: { sub: v.session, aud: 'brain', iat: v.at, exp: v.at + 60 } },
    },
    frame('d2b', 'SessionStart', { session_id: v.session, turn_id: 1, init: '{"b": 1, "a": "\\u00e9"}' }),
    frame('b2d', 'SpeechStart', { speech_id: v.speech, turn_id: 1 }),
    frame('b2d', 'SpeechChunk', { speech_id: v.speech, text: 'hi' }),
    frame('b2d', 'RTVI', { type: 'ui-command', data: '{"x": [1, 2]}' }),
    frame('b2d', 'TurnStep', { turn_id: 1, start_ms: v.ms, duration_ms: v.ms, first_output_ms: v.ms }),
    { kind: 'frame', dir: 'b2d', frame: '(unknown)', hex: 'fa07' },
    frame('d2b', 'Finalize', { speech_id: v.speech, heard_text: 'hi' }),
    { kind: 'close', dir: 'd2b', code: 1000, reason: '' },
  ]
}

const trace = (...calls: Record<string, unknown>[][]): string =>
  calls.flatMap((call, i) => call.map((e, seq) => JSON.stringify({ conn: i + 1, seq, t_ms: Math.random(), ...e }))).join('\n') + '\n'

function read(call: Record<string, unknown>[], keys = new Keys()): Normalized {
  return normalize(readTrace(trace(call)).get(1) ?? [], keys)
}

test('what varies between runs goes', () => {
  const first = read(events(ONE))
  expect(first).toEqual({
    driver: [
      'open {"auth":{"claims":{"aud":"brain","exp-iat":60,"sub":"<session>"},"header":{"kid":"<key 1>"},"scheme":"bearer"},"path":"/","query":{"session_id":"<session>"}}',
      'SessionStart {"init":"{\\"b\\":1,\\"a\\":\\"é\\"}","session_id":"<session>","turn_id":1}',
      'Finalize {"heard_text":"hi","speech_id":1}',
      'close {"code":1000,"reason":""}',
    ],
    brain: [
      'SpeechStart {"speech_id":1,"turn_id":1}',
      'SpeechChunk {"speech_id":1,"text":"hi"}',
      'RTVI {"data":"{\\"x\\":[1,2]}","type":"ui-command"}',
      'TurnStep {"first_output_ms":"<present>","turn_id":1}',
      '(unknown) {"hex":"fa07"}',
    ],
  })
  expect(read(events({ session: 'conf-b', kid: 'k9', at: 5, speech: 7, ms: 90 }))).toEqual(first)
  const respelled = events(ONE)
  Object.assign(respelled[4]?.['fields'] as object, { data: '{"x":[1,2]}' })
  expect(read(respelled)).toEqual(first)
})

test.each([
  ['a text', 3, { text: 'hi!' }],
  ['a turn', 2, { turn_id: 2 }],
  ['a gap in the ids of speech', 3, { speech_id: 2 }],
  ['a value in the data', 4, { data: '{"x": [1, 3]}' }],
  ['the order of keys in init', 1, { init: '{"a": "\\u00e9", "b": 1}' }],
  ['a number written as a float', 1, { init: '{"b": 1.0, "a": "\\u00e9"}' }],
  ['another session', 1, { session_id: 'conf-z' }],
  ['what was heard', 7, { heard_text: 'h' }],
])('%s stays', (_, at, fields) => {
  const changed = events(ONE)
  Object.assign(changed[at]?.['fields'] as object, fields)
  expect(read(changed)).not.toEqual(read(events(ONE)))
})

test('a close code, a missing frame and a second key stay', () => {
  const closed = events(ONE).map((e) => (e['kind'] === 'close' ? { ...e, code: 4000 } : e))
  expect(read(closed)).not.toEqual(read(events(ONE)))
  expect(read(events(ONE).toSpliced(3, 1))).not.toEqual(read(events(ONE)))
  const keys = new Keys()
  read(events(ONE), keys)
  expect(read(events({ ...ONE, kid: 'k2' }), keys).driver[0]).toContain('<key 2>')
})

test('a number beyond 2^53 is not rounded', () => {
  const id = (n: string) => readTrace(`{"conn":1,"kind":"frame","dir":"d2b","frame":"Interruption","fields":{"through_turn":${n}}}\n`)
  const [a, b] = ['9007199254740992', '9007199254740993'].map((n) => normalize(id(n).get(1) ?? [], new Keys()).driver)
  expect(a).not.toEqual(b)
})

test('the first difference is told', () => {
  expect(firstDifference('a', ['x', 'y'], 'b', ['x', 'y'])).toBeNull()
  expect(firstDifference('a', ['x', 'y'], 'b', ['x'])).toBe('event 2 of 2/1 differs:\n  a: y\n  b: (nothing)')
})

const REPORT = `  [PASS] one                     (12 ms)
  [FAIL] two                     (5 ms)
         → ConformanceError: no
  [SKIP] three

  1 skipped: why
`

const probe = events(ONE).toSpliced(2, 0, { kind: 'frame', dir: 'd2b', frame: 'UserMessage', fields: { turn_id: 2, text: 'say conformance-probe' } })

type Edit = (trace: string, report: string) => [string, string]
const run = (brain: Run['brain'], edit: Edit = (t, r) => [t, r], kit: Run['kit'] = 'python', group: Run['group'] = 'reference'): Run => {
  const [t, report] = edit(trace(probe, events(ONE), events(ONE)), REPORT)
  return readRun({ group, kit, brain }, 1, report, t)
}

test("the kit's report is read", () => {
  expect(readVerdicts(REPORT)).toEqual([
    { name: 'one', text: 'PASS' }, { name: 'two', text: 'FAIL: ConformanceError: no' }, { name: 'three', text: 'SKIP' },
  ])
})

type Calls = {
  errors: string[]
  groups: { name: string; scenarios: { name: string; cells: Record<string, { status: string }> }[] }[]
}
/** The whole matrix, where these runs take the place of the one that has their name. */
const matrix = (...others: Run[]): Calls => {
  const all = (['reference', 'plain'] as const).flatMap((group) =>
    (['python', 'go', 'node'] as const).flatMap((kit) => (['python', 'node'] as const).map((brain) =>
      others.find((o) => o.group === group && o.kit === kit && o.brain === brain) ?? run(brain, undefined, kit, group))))
  return compare('sdk', all) as Calls
}
/** By scenario: verdict; the brain's frames with Python's kit, Go's and Node's; the driver's with Python's brain and Node's. */
const cells = (...others: Run[]): Record<string, string> =>
  Object.fromEntries((matrix(...others).groups[0]?.scenarios ?? []).map((s) => [s.name, Object.values(s.cells).map((c) => c.status).join(' ')]))

test('runs that agree, and one that does not', () => {
  const [same, no] = ['same', 'n/a']
  expect(matrix().errors).toEqual([])
  expect(cells()).toEqual({
    '(probe)': `${no} same same same same same`, one: 'same same same same same same', two: 'same same same same same same',
    three: `${same} ${no} ${no} ${no} ${no} ${no}`,
  })
  const spoken = run('node', (t, r) => [t.replaceAll('"text":"hi"', '"text":"ho"'), r])
  expect(cells(spoken)['one']).toBe('same differs same same same same')
  const driven = run('node', (t, r) => [t.replaceAll('"init":"{', '"init":"{ \\"x\\": 1, '), r], 'go')
  expect(cells(driven)['one']).toBe('same same same same same differs')
  const own = (brain: Run['brain'], from: string, to: string) => run(brain, (t, r) => [t.replaceAll(from, to), r], 'node')
  expect(cells(own('node', '"init":"{', '"init":"{ \\"x\\": 1, '))['one']).toBe('same same same same same differs')
  expect(cells(own('python', '"init":"{', '"init":"{ \\"x\\": 1, '))['one']).toBe('same same same same differs same')
  expect(cells(own('node', '"text":"hi"', '"text":"ho"'))['one']).toBe('same same same differs same same')
  const failed = run('node', (t, r) => [t, r.replace('[PASS]', '[FAIL]')])
  expect(cells(failed)['one']).toBe('differs same same same same same')
})

test('kits that print something else about one brain are an error of the bench; their times may differ', () => {
  const report = (from: string, to: string, kit: Run['kit'] = 'go'): Run => run('node', (t, r) => [t, r.replace(from, to)], kit)
  expect(matrix(report('(12 ms)', '(99 ms)')).errors).toEqual([])
  expect(matrix(report('why', 'because')).errors).toEqual([
    'reference: the reports differ: event 6 of 7/7 differs:\n  python kit + node brain:   1 skipped: why\n  go kit + node brain:   1 skipped: because',
  ])
  expect(matrix(report('why', 'because', 'node')).errors).toEqual([
    'reference: the reports differ: event 6 of 7/7 differs:\n  python kit + node brain:   1 skipped: why\n  node kit + node brain:   1 skipped: because',
  ])
})

test('a matrix with a run missing is not compared', () => {
  expect(() => compare('sdk', [run('python'), run('node')])).toThrow('no run')
})

test('calls that cannot be matched to the scenarios are errors of the bench', () => {
  expect(run('node', (t, r) => [t.replaceAll('"conn":3', '"conn":2'), r]).errors).toEqual([
    'reference: python kit + node brain: 2 connections, want 3: the probe and one per scenario that ran',
  ])
  expect(run('node', (t, r) => [t.replace('say conformance-probe', 'hello'), r]).errors).toEqual([
    'reference: python kit + node brain: connection 1 is not the probe',
  ])
  expect(cells(run('node', (t, r) => [t.replaceAll('"conn":3', '"conn":2'), r]))['two']).toBe('same differs same same same differs')
})

test('the counts and the provider of a step stay', () => {
  const step = (fields: object) => {
    const changed = events(ONE)
    Object.assign(changed[5]?.['fields'] as object, fields)
    return read(changed)
  }
  expect(step({ counts: '{"a":1}' })).not.toEqual(step({ counts: '{"a":2}' }))
  expect(step({ provider: 'x' })).not.toEqual(step({ provider: 'y' }))
})

test('a token for another session stays', () => {
  const changed = events(ONE)
  Object.assign((changed[0] as { auth: { claims: object } }).auth.claims, { sub: 'conf-z' })
  expect(read(changed)).not.toEqual(read(events(ONE)))
})

test('the errors of a run are in calls.json', () => {
  expect(matrix(run('node', (t, r) => [t.replace('say conformance-probe', 'hello'), r])).errors).toContain(
    'reference: python kit + node brain: connection 1 is not the probe',
  )
})

test('calls.json holds the exit code of each kit, and -1 for one that was killed', () => {
  const { runs } = matrix({ ...run('node'), exit: 7 }, { ...run('python'), exit: null }) as unknown as { runs: { exit: number }[] }
  expect(runs.map((r) => r.exit).toSorted((a, b) => a - b)).toEqual([-1, ...Array<number>(10).fill(1), 7])
})

test('a brain that goes on after its input closed is an error, and one that ends is not', async () => {
  const program = (then: string): Promise<{ url: string; stop: () => Promise<void> }> =>
    startServer(process.execPath, ['-e', `console.log('ws://x'); process.stdin.resume().on('end', () => { ${then} })`], 1_000)
  const [ends, hangs] = await Promise.all([program(''), program('setInterval(() => {}, 1000)')])
  expect([ends.url, hangs.url]).toEqual(['ws://x', 'ws://x'])
  await ends.stop()
  await expect(hangs.stop()).rejects.toThrow('did not end when it was told to')
})
