/** What is taken out of a trace before two runs are compared, and what must stay. */
import { expect, test } from 'vitest'
import { compare, readRun, readVerdicts, type Run } from './calls.ts'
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

const run = (brain: 'python' | 'node', edit: (trace: string, report: string) => [string, string] = (t, r) => [t, r]): Run => {
  const [t, report] = edit(trace(probe, events(ONE), events(ONE)), REPORT)
  return readRun('reference', brain, 1, report, t)
}

test("the kit's report is read", () => {
  expect(readVerdicts(REPORT)).toEqual([
    { name: 'one', text: 'PASS' }, { name: 'two', text: 'FAIL: ConformanceError: no' }, { name: 'three', text: 'SKIP' },
  ])
})

type Cells = { scenarios: { name: string; cells: Record<string, { status: string; detail?: string }> }[] }[]
const cells = (node: Run): Record<string, string[]> => {
  const { groups } = compare('sdk', new Map([['reference', [run('python'), node]]])) as { groups: Cells }
  return Object.fromEntries((groups[0]?.scenarios ?? []).map((s) => [s.name, Object.values(s.cells).map((c) => c.status)]))
}

test('two runs that agree, and one that does not', () => {
  const same = { '(probe)': ['n/a', 'same'], one: ['same', 'same'], two: ['same', 'same'], three: ['same', 'n/a'] }
  expect(run('node').errors).toEqual([])
  expect(cells(run('node'))).toEqual(same)
  const other = run('node', (t, r) => [t.replaceAll('"text":"hi"', '"text":"ho"'), r.replace('no', 'yes')])
  expect(cells(other)).toEqual({ '(probe)': ['n/a', 'differs'], one: ['same', 'differs'], two: ['differs', 'differs'], three: ['same', 'n/a'] })
  const failed = run('node', (t, r) => [t, r.replace('[PASS]', '[FAIL]')])
  expect(cells(failed)['one']).toEqual(['differs', 'same'])
})

test('calls that cannot be matched to the scenarios are errors of the bench', () => {
  expect(run('node', (t, r) => [t.replaceAll('"conn":3', '"conn":2'), r]).errors).toEqual([
    'reference: python kit + node brain: 2 connections, want 3: the probe and one per scenario that ran',
  ])
  expect(run('node', (t, r) => [t.replace('say conformance-probe', 'hello'), r]).errors).toEqual([
    'reference: python kit + node brain: connection 1 is not the probe',
  ])
  expect(cells(run('node', (t, r) => [t.replaceAll('"conn":3', '"conn":2'), r]))['two']).toEqual(['same', 'differs'])
})
