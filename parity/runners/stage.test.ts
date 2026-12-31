import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { BENCH } from './bench.ts'
import { replaySdk } from './fake/replay-stage.ts'
import { JsonObject, parseJson, type Json } from './lossless.ts'
import { loadStageSdk, type StageSdk, type StageTypes } from './scripted/sdk.ts'
import { readCase, readCases, runCase, runCases, troubleIn, writeResults, type StageCase, type StageStepResult } from './stage.ts'

const cases = readCases(join(BENCH, 'stage/cases'))

function expectOf(step: JsonObject): StageStepResult {
  const want = step.get('expect') as JsonObject | undefined
  const lines = (key: string): string[] => [...((want?.get(key) ?? []) as string[])]
  return { events: lines('events'), log: lines('log') }
}

/** `1.0` as `1` and `9007199254740993` as JavaScript rounds it: what a replay in JavaScript cannot keep. */
const plainNumbers = (text: string): string =>
  text.replace(/(?<=[[ :])-?\d[\d.e+-]*(?=[,\]}]|$)/g, (n) => (Number.isNaN(Number(n)) ? n : String(Number(n))))
const comparable = (steps: readonly StageStepResult[]) => steps.map(({ events, log }) => ({ events: events.map(plainNumbers), log }))

describe('the runner writes down again what Python did, in every case', () => {
  test('there are cases', () => expect(cases.length).toBeGreaterThanOrEqual(96))

  test.each(cases)('$name', async (c) => {
    const got = await runCase(replaySdk(c.steps, expectOf), c)
    expect(comparable(got.steps)).toEqual(comparable(c.steps.map(expectOf)))
  })
})

// ─── What reaches the Stage ───────────────────────────────────────────────────

const NO_MOVES = '"moves": []'
const make = (what: string, ...steps: string[]): StageCase =>
  readCase(`{"name": "made", ${what}, "steps": [${steps.join(', ')}]}`, 'made')

/** An SDK whose Stage is `stage`, made with the options that the runner gives. */
function sdkWith(stage: (options: StageTypes.StageOptions) => object, more: object = {}): StageSdk {
  const base = replaySdk([], expectOf)
  return { ...base, Stage: class { constructor(o: StageTypes.StageOptions) { return stage(o) } }, ...more } as unknown as StageSdk
}
const run = async (sdk: StageSdk, c: StageCase): Promise<StageStepResult[]> => (await runCase(sdk, c)).steps

test('a step hands its values to the Stage as an app would', async () => {
  const seen: unknown[] = []
  const tell = (name: string) => (...args: unknown[]) => (seen.push([name, ...args]), null)
  const c = make(NO_MOVES,
    '{"send": {"move": "a", "args": [["q", 1], ["p", "x"], ["q", 2.5]], "when": "quiet", "queue": false}}',
    '{"send": {"move": "a"}}',
    '{"cue": {"verb": "show", "args": ["x"]}}',
    '{"cue": {"verb": "show", "resolved": ["y"], "at": "w", "before": 3, "unit": 1, "auto": true, "sentence": "s"}}',
    '{"landed": {"moves": "a"}}',
    '{"landed": {"moves": ["a", "b"], "event": {"x": null}, "call_ref": "c1"}}',
    '{"abandon": {"call_ref": "c1"}}', '{"abandon": {"call_ref": "c1", "detail": "why"}}',
    '{"shown": "c1"}')
  await run(sdkWith(() => Object.fromEntries(['send', 'cue', 'landed', 'abandon', 'shown'].map((name) => [name, tell(name)]))), c)
  expect(seen).toEqual([
    ['send', 'a', { q: 2.5, p: 'x' }, { when: 'quiet', queue: false }],
    ['send', 'a', undefined, {}],
    ['cue', { verb: 'show', args: ['x'], at: '', before: 0, unit: 0, auto: false, resolved: null, sentence: '' }],
    ['cue', { verb: 'show', args: [], at: 'w', before: 3, unit: 1, auto: true, resolved: ['y'], sentence: 's' }],
    ['landed', 'a', {}],
    ['landed', ['a', 'b'], { event: { x: null }, callRef: 'c1' }],
    ['abandon', 'c1'], ['abandon', 'c1', 'why'],
    ['shown', 'c1'],
  ])
  expect(Object.keys((seen[0] as [string, string, object])[2])).toEqual(['q', 'p'])
})

test('the options, the moves and the clock', async () => {
  const seen: StageTypes.StageOptions[] = []
  const times: number[] = []
  const stage = (o: StageTypes.StageOptions): object => {
    seen.push(o)
    return { visitorSpoke: () => times.push(o.clock!()) }
  }
  const moves = '"moves": [{"id": "a", "class": "look", "args": ["x"]}, {"id": "b", "verb": "go", "class": "navigate", "say": "s", "claims": ["c"], "objects": ["o"]}]'
  const spoke = '{"visitor_spoke": true}'
  await run(sdkWith(stage), make(moves, spoke, '{"advance_ms": 125}', spoke, '{"advance_us": 1600}', spoke))
  expect(times).toEqual([1_000_000, 1_000_125, 1_000_126.6])
  expect([...seen[0]!.moves]).toEqual([
    { id: 'a', verb: null, class: 'look', args: ['x'], say: '', claims: [], objects: [] },
    { id: 'b', verb: 'go', class: 'navigate', args: [], say: 's', claims: ['c'], objects: ['o'] },
  ])
  for (const name of ['resolve', 'backstop', 'onLanded', 'resultTimeoutMs']) expect(seen[0]).not.toHaveProperty(name)

  const timeouts = async (json: string): Promise<unknown> => {
    await run(sdkWith(stage), make(`${NO_MOVES}, "options": ${json}`, spoke))
    return seen.at(-1)!.resultTimeoutMs
  }
  expect(await timeouts('{"result_timeout_ms": 250}')).toBe(250)
  expect(await timeouts('{"result_timeouts_ms": {"look": 125}}')).toEqual({ look: 125 })
  expect(await timeouts('{"result_timeout_ms": 250, "result_timeouts_ms": {"look": 125}}'))
    .toEqual({ look: 125, navigate: 250, reversible: 250, confirmed: 250 })
})

test('a spec reaches loadSpec as text, with its numbers as they are written', async () => {
  const seen: unknown[] = []
  const loadSpec = (source: unknown) => (seen.push(source), { moveSet: () => [] })
  await run(sdkWith(() => ({ visitorSpoke() {} }), { loadSpec }), make('"spec": {"a": 1.0, "10": 2, "b": 1e2}', '{"visitor_spoke": true}'))
  expect(seen).toEqual(['{"a":1.0,"10":2,"b":1e2}'])
})

// ─── Trouble and failures ─────────────────────────────────────────────────────

describe('nothing that goes wrong is silent', () => {
  const RUNNING = '{"running": true}'

  test('a Stage that is not written yet', async () => {
    const stub = await runCase(await loadStageSdk(), make(NO_MOVES, RUNNING, RUNNING))
    // When the bodies land, this case runs. Then the stub is one we make.
    if (stub.steps[0]!.log.length > 0) expect(stub.steps[0]!.log[0]).toMatch(/^\[runner\] Error: the Stage of this case cannot be made: /)
    const got = await run(sdkWith(() => { throw new Error('not yet') }), make(NO_MOVES, RUNNING, RUNNING))
    expect(got).toEqual([
      { events: [], log: ['[runner] Error: the Stage of this case cannot be made: Error: not yet'] },
      { events: [], log: [] },
    ])
  })

  test('an error that leaves the Stage is a result, and the case goes on', async () => {
    const got = await run(sdkWith(() => ({ running: () => { throw new TypeError('no') }, reaction: () => 'r' })), make(NO_MOVES, RUNNING, '{"reaction": true}'))
    expect(got).toEqual([{ events: ['raised TypeError "no"'], log: [] }, { events: ['return "r"'], log: [] }])
  })

  test('only an unknown move is one', async () => {
    const stack = sdkWith(() => ({ send: () => { throw new RangeError('Maximum call stack size exceeded') } }))
    const known = make('"moves": [{"id": "a", "class": "look"}]', '{"send": {"move": "a"}}', '{"send": {"move": "b"}}')
    expect((await run(stack, known)).map((s) => s.events)).toEqual([
      ['raised RangeError "Maximum call stack size exceeded"'], ['return {"error": "unknown_move"}'],
    ])
  })

  test.each([
    ['undefined where null is promised', () => ({ reaction: () => undefined }), '{"reaction": true}', /cannot be written: TypeError: JSON cannot hold undefined/],
    ['a result with a field missing', () => ({ expire: () => [{ refused: [] }] }), '{"expire": true}', /JSON cannot hold undefined/],
    ['a result without a type', () => ({ handle: () => ({}) }), '{"page": {}}', /handle returned something without a type/],
    ['a real timer', () => ({ visitorSpoke: () => clearTimeout(setTimeout(() => {}, 1)) }), '{"visitor_spoke": true}', /a real timer was started/],
    ['a rejection that nobody caught', () => ({ visitorSpoke: () => void Promise.reject(new Error('lost')) }), '{"visitor_spoke": true}', /unhandledRejection: Error: lost/],
    ['a turn that never ends', () => ({ async *cued() { await new Promise(() => {}) } }), '{"turn": []}', /the step never ends/],
    ['a watch that ends', () => ({ watch: async () => {} }), '{"watch": {"sleeps": 1}}', /watch ended by itself/],
    ['a step that this runner lacks', () => ({}), '{"sing": true}', /does not have the step sing/],
    ['a step with two actions', () => ({}), '{"expire": true, "running": true}', /exactly one action/],
  ])('%s', async (_, stage, step, log) => {
    const parse = () => ({ event: 'stage_hello', payload: {} })
    const got = await run(sdkWith(stage, { StagePageEvents: { parse } }), make(NO_MOVES, step))
    expect(got.flatMap(troubleIn).join('\n')).toMatch(log)
  })

  test('a watch that goes on when its sleep failed', async () => {
    const stubborn = sdkWith(() => ({
      async watch(_: unknown, { sleep }: { sleep: (ms: number) => Promise<void> }) {
        while (true) await sleep(1).catch(() => {})
      },
    }))
    const [step] = await run(stubborn, make(NO_MOVES, '{"watch": {"sleeps": 1}}'))
    expect(step!.log.join('\n')).toMatch(/waits again after its sleep failed\n.*the step never ends/)
  })

  test('a callback that gets a bad value is told, also when the Stage hides it', async () => {
    const hides = sdkWith((o) => ({
      visitorSpoke() {
        try { o.onDrop!({} as never, 'unresolved') } catch { /* hidden */ }
      },
    }))
    const [step] = await run(hides, make(NO_MOVES, '{"visitor_spoke": true}'))
    expect(step!.log[0]).toMatch(/^\[runner\] on_drop got what cannot be written/)
  })
})

test('the run counts the cases with trouble, and the command ends with 1', async () => {
  const sdk = sdkWith(() => ({ reaction: () => null }))
  const good = make(NO_MOVES, '{"reaction": true}')
  const bad = make(NO_MOVES, '{"sing": true}')
  expect((await runCases(sdk, [good, bad, good])).troubled).toBe(1)

  const folder = mkdtempSync(join(tmpdir(), 'stage-'))
  try {
    writeFileSync(join(folder, 'made.json'), '{"name": "made", "moves": [], "steps": [{"sing": true}]}')
    const { VITEST: _, ...env } = process.env
    const command = [join(BENCH, 'runners/stage.ts'), '--cases', folder, '--out', join(folder, 'out.txt')]
    expect(spawnSync(process.execPath, command, { env }).status).toBe(1)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test('the results are sorted by name, and half a surrogate pair is an escape', () => {
  const text = writeResults('x', ['b', 'a', 'B'].map((name) => ({ name, steps: [{ events: ['\ud800'], log: [] }] })))
  const names = ((parseJson(text) as JsonObject).get('cases') as Json[]).map((c) => (c as JsonObject).get('name'))
  expect(names).toEqual(['B', 'a', 'b'])
  expect(text).toContain('"\\ud800"')
})
