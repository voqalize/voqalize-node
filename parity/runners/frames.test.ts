import { AsyncLocalStorage } from 'node:async_hooks'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { readCase, readCases, runCase, runCases, troubleIn, writeResults, type CaseResult, type FrameCase } from './frames.ts'
import { FakeClock } from './fake/clock.ts'
import { JsonObject, parseJson, stringifyJson, toPlain, type Json } from './lossless.ts'
import { loadSdk, type Sdk } from './scripted/sdk.ts'
import { BENCH } from './bench.ts'

const sdk = await loadSdk()
sdk.silence()
const cases = readCases(join(BENCH, 'cases'))

/** What must come of a case: Node's pinned result where a difference is approved, else Python's. */
function expected(c: FrameCase): CaseResult {
  const read = (folder: string) => parseJson(readFileSync(join(BENCH, folder, `${c.name}.json`), 'utf8')) as JsonObject
  const pinned = existsSync(join(BENCH, 'pins/frames', `${c.name}.json`))
  const from = read(pinned ? 'pins/frames' : 'cases')
  const steps = from.get('steps') as JsonObject[]
  return {
    name: c.name,
    steps: steps.map((step) => {
      const want = toPlain(pinned ? step : (step.get('expect') ?? new JsonObject())) as Partial<CaseResult['steps'][number]>
      return { frames: want.frames ?? [], log: want.log ?? [], ...(want.returned === true && { returned: true }) }
    }),
    ended: (from.get('ended') as CaseResult['ended'] | undefined) ?? 'ok',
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

describe('every shared case', () => {
  test('there are cases', () => expect(cases.length).toBeGreaterThanOrEqual(56))

  test.each(cases)('$name', async (c) => {
    const got = await runCase(sdk, c)
    expect(got.steps.flatMap(troubleIn)).toEqual([])
    expect(comparable(got)).toEqual(comparable(expected(c)))
  })
})

// ─── Trouble in a case ────────────────────────────────────────────────────────

const START = '{"send": {"session_start": {"session_id": "s", "turn_id": 1, "wire_version": 3}}}'
const make = (brain: string, ...steps: string[]): FrameCase =>
  readCase(`{"name": "made", "brain": ${brain}, "steps": [${steps.join(', ')}]}`, 'made')

/** The SDK with a brain that does `hook` in `onSessionStart`. */
const withHook = (hook: () => unknown): Sdk => ({
  ...sdk,
  runSession: (socket, options, internals) =>
    sdk.runSession(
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
    expect((await runCase(sdk, plain)).steps.flatMap(troubleIn)).toEqual([])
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
    const throws: Sdk = { ...sdk, runSession: () => { throw new Error('not written yet') } }
    expect((await runCase(throws, plain)).ended).toBe('error')
    const rejects: Sdk = { ...sdk, runSession: async () => Promise.reject(new Error('no')) }
    expect(await runCase(rejects, plain)).toEqual({
      name: 'made',
      steps: [{ frames: [], log: [], returned: true }, { frames: [], log: [] }],
      ended: 'error',
    })
  })

  test('a session that never returns is hung, not an error and not a wait', async () => {
    const hung: Sdk = { ...sdk, runSession: () => new Promise(() => {}) }
    expect((await runCase(hung, plain)).ended).toBe('hung')
    // One that keeps setting timers is hung too, after an hour of its own time.
    const ticking: Sdk = {
      ...sdk,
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
    const got = await runCase(sdk, stuck)
    expect(got.ended).toBe('ok')
    expect(got.steps[2]).toEqual({ frames: [], log: ['[session_end] called'], returned: true })
  })

  test('a case this brain or this runner cannot run says so', async () => {
    const unknown = make('{"greet": {"*": [{"do": "sing"}]}}', START, '{"close": true}')
    const got = await runCase(sdk, unknown)
    expect(got.ended).toBe('error')
    expect(got.steps[0]!.log).toEqual(['[runner] this case cannot run: the scripted brain does not have: sing'])
    for (const steps of [[START], ['{"close": true}', START], ['{"jump": 1}', '{"close": true}'], ['{"open": "a", "advance_ms": 1}', '{"close": true}']]) {
      expect((await runCase(sdk, make('{}', ...steps))).ended).toBe('error')
    }
  })
})

test('an error that a case leaves for a later one fails the run', async () => {
  let kept: (() => void) | undefined
  const leaves = withHook(() => {
    if (kept === undefined) kept = AsyncLocalStorage.bind(() => void Promise.reject(new Error('late')))
    else kept()
  })
  const { results, troubled } = await runCases(leaves, [plain, plain])
  expect(results.flatMap((r) => r.steps.flatMap(troubleIn))).toEqual([])
  expect(troubled).toBe(1)
  expect((await runCases(sdk, [plain, plain])).troubled).toBe(0)
})

test('the command ends with 1 when a case had trouble', () => {
  const folder = mkdtempSync(join(tmpdir(), 'frames-'))
  try {
    const run = (brain: string): number | null => {
      writeFileSync(join(folder, 'made.json'), `{"name": "made", "brain": ${brain}, "steps": [${START}, {"close": true}]}`)
      const { VITEST: _, ...env } = process.env
      return spawnSync(process.execPath, [join(BENCH, 'runners/frames.ts'), '--cases', folder, '--out', join(folder, 'out.txt')], { env }).status
    }
    expect([run('{}'), run('{"greet": {"*": [{"do": "sing"}]}}')]).toEqual([0, 1])
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test('a clock that does not fire what is due is an error, and no wait without end', async () => {
  const stuck: Sdk = {
    ...sdk,
    runSession: (_socket, _options, { clock }) => {
      Object.assign(clock as FakeClock, { fireNext: () => false })
      clock.setTimer(() => {}, 10)
      return new Promise(() => {})
    },
  }
  const got = await runCase(stuck, plain)
  expect(got.ended).toBe('error')
  expect(got.steps.flatMap((s) => s.log).join()).toContain('a timer of the fake clock is due and does not fire')
})

test('the results are sorted by name and keep their numbers', () => {
  const text = writeResults('x', ['b', 'a', 'B'].map((name) => ({ name, steps: [{ frames: [], log: [] }], ended: 'ok' as const })))
  const names = ((parseJson(text) as JsonObject).get('cases') as Json[]).map((c) => (c as JsonObject).get('name'))
  expect(names).toEqual(['B', 'a', 'b'])
  expect(text).toBe(stringifyJson(parseJson(text), { indent: 2 }) + '\n')
})
