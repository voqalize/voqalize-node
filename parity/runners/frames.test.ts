import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { throwawaySdk } from './fake/throwaway-sdk.ts'
import { readCase, readCases, runCase, troubleIn, writeResults, type CaseResult, type FrameCase } from './frames.ts'
import { JsonObject, parseJson, stringifyJson, toPlain, type Json } from './lossless.ts'
import type { Sdk } from './scripted/sdk.ts'
import { BENCH } from './bench.ts'

const cases = readCases(join(BENCH, 'cases'))

/** What each step of a case expects, in the shape of a result. */
function expected(c: FrameCase): CaseResult {
  const raw = parseJson(readFileSync(join(BENCH, 'cases', `${c.name}.json`), 'utf8')) as JsonObject
  return {
    name: c.name,
    steps: c.steps.map((step) => {
      const want = toPlain(step.get('expect') ?? new JsonObject()) as Partial<CaseResult['steps'][number]>
      return { frames: want.frames ?? [], log: want.log ?? [], ...(want.returned === true && { returned: true }) }
    }),
    ended: (raw.get('ended') as CaseResult['ended'] | undefined) ?? 'ok',
  }
}

/** The judge's rule: frames in order, JSON text in them by value; log entries in order per stream. */
function comparable(result: CaseResult): unknown {
  return {
    ...result,
    steps: result.steps.map((step) => ({
      ...step,
      frames: step.frames.map((frame) => {
        const copy = structuredClone(frame) as { rtvi?: { data?: unknown } }
        if (typeof copy.rtvi?.data === 'string') copy.rtvi.data = JSON.parse(copy.rtvi.data)
        return copy
      }),
      log: Object.groupBy(step.log, (entry) => /^\[[^\]]*\]/.exec(entry)?.[0] ?? ''),
    })),
  }
}

/**
 * Where Node cannot give what Python gives. Each is pinned to the text that differs, so that no other
 * difference hides behind it. The judge has its own list; this one is about the runner's tests.
 */
const DIFFERS: Record<string, { gone: string[]; instead: string[] }> = {
  // Schema libraries for TypeScript do not turn "2" into 2, and JavaScript has one kind of number.
  app_events_lax_numbers: {
    gone: [
      '[rtvi 1] app_event quantity_set {"item_id":"a","quantity":2}',
      '[rtvi 2] called type=ui-event data={"event":"quantity_set","payload":{"item_id":"a","quantity":2.0}}',
    ],
    instead: [
      '[rtvi 1] app_event none',
      '[rtvi 2] called type=ui-event data={"event":"quantity_set","payload":{"item_id":"a","quantity":2}}',
    ],
  },
  // Numbers beyond 2^53 in `session.init` are rounded; `initJson` has them whole.
  session_start_fields: {
    gone: ['[session_start] called init={"z": 1, "a": {"big": 12345678901234567890, "s": "x"}} capabilities=["late","speech_cancel"]'],
    instead: ['[session_start] called init={"z": 1, "a": {"big": 12345678901234567000, "s": "x"}} capabilities=["late","speech_cancel"]'],
  },
  // A hook that is not a turn's cannot be told that the call is over, so it never says `cut`.
  teardown_on_end: { gone: ['[rtvi s] cut'], instead: [] },
}

const logOf = (steps: { log: string[] }[]): string[] => steps.flatMap((step) => step.log).sort()

describe('every shared case, with the throwaway session', () => {
  test('there are cases', () => expect(cases.length).toBeGreaterThanOrEqual(47))

  test.each(cases)('$name', async (c) => {
    const got = await runCase(throwawaySdk, c)
    expect(got.steps.flatMap(troubleIn)).toEqual([])
    const differs = DIFFERS[c.name]
    if (differs === undefined) {
      expect(comparable(got)).toEqual(comparable(expected(c)))
      return
    }
    expect(got.ended).toBe('ok')
    expect(got.steps.map((s) => s.frames)).toEqual(expected(c).steps.map((s) => s.frames))
    const want = logOf(expected(c).steps)
    for (const entry of differs.gone) want.splice(want.indexOf(entry), 1)
    expect(logOf(got.steps)).toEqual([...want, ...differs.instead].sort())
  })
})

// ─── Trouble in a case ────────────────────────────────────────────────────────

const START = '{"send": {"session_start": {"session_id": "s", "turn_id": 1, "wire_version": 3}}}'
const make = (brain: string, ...steps: string[]): FrameCase =>
  readCase(`{"name": "made", "brain": ${brain}, "steps": [${steps.join(', ')}]}`, 'made')

/** The throwaway SDK with a brain that does `hook` in `onSessionStart`. */
const withHook = (hook: () => unknown): Sdk => ({
  ...throwawaySdk,
  runSession: (socket, options, internals) =>
    throwawaySdk.runSession(
      socket,
      {
        ...options,
        brain: (identity) => {
          const brain = options.brain(identity)
          const scripted = brain.onSessionStart.bind(brain)
          brain.onSessionStart = async (session) => {
            await scripted(session)
            await hook()
          }
          return brain
        },
      },
      internals,
    ),
})

const plain = make('{}', START, '{"close": true}')

describe('trouble in a case is recorded where it happened, and the next case runs', () => {
  test('an unhandled rejection', async () => {
    const got = await runCase(withHook(() => void Promise.reject(new Error('nobody caught me'))), plain)
    expect(got.steps[0]!.log).toContain('[runner] unhandledRejection: Error: nobody caught me')
    expect(got.ended).toBe('ok')
    expect((await runCase(throwawaySdk, plain)).steps.flatMap(troubleIn)).toEqual([])
  })

  test('an exception thrown from a callback', async () => {
    const bad = withHook(() => void setImmediate(() => { throw new Error('from a callback') }))
    const got = await runCase(bad, plain)
    expect(got.steps[0]!.log).toContain('[runner] uncaughtException: Error: from a callback')
  })

  test('a real timer', async () => {
    let timer: NodeJS.Timeout | undefined
    const got = await runCase(withHook(() => void (timer = setTimeout(() => {}, 60_000))), plain)
    clearTimeout(timer)
    expect(got.steps[0]!.log.join('\n')).toMatch(/\[runner\] a real timer was started \(frames\.test\.ts:\d+\)/)
  })

  test('a session that yields for ever', async () => {
    let on = true
    const spin = (): void => void (on && setImmediate(spin))
    const got = await runCase(withHook(spin), plain)
    on = false
    expect(got.ended).toBe('error')
    expect(got.steps[0]!.log.join('\n')).toContain('[runner] SettleError: the session never became quiet')
    expect(got.steps).toHaveLength(2)
  })

  test('runSession that throws at the call, or rejects', async () => {
    const throws: Sdk = { ...throwawaySdk, runSession: () => { throw new Error('not written yet') } }
    expect((await runCase(throws, plain)).ended).toBe('error')
    const rejects: Sdk = { ...throwawaySdk, runSession: async () => Promise.reject(new Error('no')) }
    expect(await runCase(rejects, plain)).toEqual({
      name: 'made',
      steps: [{ frames: [], log: [], returned: true }, { frames: [], log: [] }],
      ended: 'error',
    })
  })

  test('a session that never returns is hung, not an error and not a wait', async () => {
    const hung: Sdk = { ...throwawaySdk, runSession: () => new Promise(() => {}) }
    expect((await runCase(hung, plain)).ended).toBe('hung')
    // One that keeps setting timers is hung too, after an hour of its own time.
    const ticking: Sdk = {
      ...throwawaySdk,
      runSession: (_socket, _options, { clock }) => {
        const tick = (): void => void clock.setTimer(tick, 60_000)
        tick()
        return new Promise(() => {})
      },
    }
    expect((await runCase(ticking, plain)).ended).toBe('hung')
  })

  test('a hook that never settles ends with the call, after the closing limit', async () => {
    const stuck = make('{"rtvi": {"r": [{"do": "await_cut"}]}}', START,
      '{"send": {"rtvi": {"type": "RTVI_TYPE_CLIENT_MESSAGE", "data": "{}", "id": "r"}}}', '{"close": true}')
    const got = await runCase(throwawaySdk, stuck)
    expect(got.ended).toBe('ok')
    expect(got.steps[2]).toEqual({ frames: [], log: ['[session_end] called'], returned: true })
  })

  test('a case this brain or this runner cannot run says so', async () => {
    const unknown = make('{"greet": {"*": [{"do": "sing"}]}}', START, '{"close": true}')
    const got = await runCase(throwawaySdk, unknown)
    expect(got.ended).toBe('error')
    expect(got.steps[0]!.log).toEqual(['[runner] this case cannot run: the scripted brain does not have: sing'])
    for (const steps of [[START], ['{"close": true}', START], ['{"jump": 1}', '{"close": true}'], ['{"open": "a", "advance_ms": 1}', '{"close": true}']]) {
      expect((await runCase(throwawaySdk, make('{}', ...steps))).ended).toBe('error')
    }
  })
})

test('the results are sorted by name and keep their numbers', () => {
  const text = writeResults('x', ['b', 'a', 'B'].map((name) => ({ name, steps: [{ frames: [], log: [] }], ended: 'ok' as const })))
  const names = ((parseJson(text) as JsonObject).get('cases') as Json[]).map((c) => (c as JsonObject).get('name'))
  expect(names).toEqual(['B', 'a', 'b'])
  expect(text).toBe(stringifyJson(parseJson(text), { indent: 2 }) + '\n')
})
