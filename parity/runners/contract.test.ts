import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, test } from 'vitest'
import { BENCH } from './bench.ts'
import { canRun, geminiContext, openaiContext, readScript, readScripts, runScript, runScripts, troubleIn, writeResults, type RunResult } from './contract.ts'
import { miniSdk } from './fake/mini-brain.ts'
import { parseJson } from './lossless.ts'
import { pyDumps, pyStr } from './pytext.ts'
import { Gates } from './scripted/brain.ts'
import { ScriptedGemini, ScriptedOpenAI, type Engine } from './scripted/models.ts'
import type { BrainSdk } from './scripted/sdk.ts'

const scripts = readScripts(join(BENCH, 'contract'))
const python = JSON.parse(readFileSync(join(BENCH, 'generated/results/contract.json'), 'utf8')) as { runs: RunResult[] }

/** Scripts that need nothing the small brain lacks, so what is written down must be Python's. */
const PLAIN: Readonly<Record<string, readonly Engine[]>> = {
  a_barge_in_before_the_follow_up_speaks_keeps_the_result: ['openai'],
  a_failing_and_an_awaited_call_in_one_hop_are_both_answered: ['openai'],
  a_note_between_turns_is_a_user_turn: ['gemini', 'openai'],
  a_plain_turn_is_one_unit: ['gemini', 'openai'],
  a_silent_hop_opens_no_unit: ['gemini', 'openai'],
  a_system_instruction_set_between_turns: ['gemini', 'openai'],
  a_tool_gets_the_arguments_the_model_sent: ['gemini', 'openai'],
  a_tool_reaches_the_session: ['gemini', 'openai'],
  a_tool_result_of_null: ['gemini', 'openai'],
  a_tool_result_that_is_a_list: ['gemini', 'openai'],
  a_unit_heard_in_full_stays_as_it_was: ['gemini', 'openai'],
  an_unfinished_stream_after_a_call_still_follows_up: ['gemini', 'openai'],
  calls_in_one_chunk_run_in_the_order_given: ['gemini'],
  calls_run_in_the_order_the_model_produced_them: ['gemini', 'openai'],
  every_call_is_answered: ['gemini', 'openai'],
  every_request_extends_the_last: ['gemini', 'openai'],
  reasoning_goes_back_unspoken: ['gemini'],
  several_calls_after_speech_are_one_unit: ['gemini', 'openai'],
  speech_either_side_of_a_tool_is_two_units: ['gemini', 'openai'],
  the_tools_are_read_once_per_turn: ['gemini', 'openai'],
}

type Ask = (request: object) => Promise<AsyncIterable<unknown>>

let sdk: BrainSdk
beforeAll(async () => {
  sdk = await miniSdk()
  sdk.silence()
})

const scriptOf = (parts: object, name = 's') => readScript(JSON.stringify({ name, hops: [], steps: [{ user: 'hello' }], ...parts }), name)
const said = (run: RunResult): string[] => run.steps.flatMap(troubleIn)

describe('a brain that is no part of the SDK', () => {
  for (const [name, engines] of Object.entries(PLAIN)) {
    test.each(engines)(`${name} [%s] is written down as Python's is`, async (engine) => {
      const run = await runScript(sdk, scripts.find((s) => s.name === name)!, engine)
      const got = JSON.parse(writeResults('x', [run])) as { runs: RunResult[] }
      expect(got.runs[0]).toEqual(python.runs.find((r) => r.name === name && r.engine === engine))
    })
  }
})

test('every script is read, and only the one with a synchronous tool is left out', () => {
  expect(scripts.filter((s) => !canRun(s)).map((s) => s.name)).toEqual(['a_sync_tool_is_refused'])
  const runs = scripts.flatMap((s) => s.engines.map((e) => `${s.name}.${e}`)).toSorted()
  expect(runs).toEqual(python.runs.map((r) => `${r.name}.${r.engine}`).toSorted())
})

test('a tool that ran without a session is told apart', async () => {
  const script = scripts.find((s) => s.name === 'a_tool_reaches_the_session')!
  const run = await runScript(await miniSdk({ noSession: true }), script, 'gemini')
  expect(run.steps.flatMap((s) => s.tools)[0]).toMatch(/ session=false$/)
})

test.each([
  ['gemini', { config: { toolConfig: { functionCallingConfig: { mode: 'NONE' } } } }, 1],
  ['gemini', { config: { toolConfig: { functionCallingConfig: { mode: 'ANY' } } } }, 2],
  ['openai', { tool_choice: 'none' }, 2],
  ['openai', { tool_choice: 'auto' }, 3],
] as const)('a scripted %s that may not call a tool answers instead: %j', async (engine, asked, steps) => {
  const { client } = new (engine === 'gemini' ? ScriptedGemini : ScriptedOpenAI)([parseJson('[{"call": "ping"}]')], new Gates())
  const { models, responses } = client as { models?: { generateContentStream: Ask }; responses?: { create: Ask } }
  const seen: unknown[] = []
  for await (const step of await (models?.generateContentStream ?? responses!.create)({ model: 'm', contents: [], ...asked })) seen.push(step)
  expect(seen).toHaveLength(steps)
})

describe('trouble is told, never hidden', () => {
  test('a brain that cannot be made', async () => {
    const broken = { ...sdk, setVoiceClock: () => { throw new Error('not written yet') } }
    const { results, troubled } = await runScripts(broken, [scriptOf({})])
    expect(troubled).toBe(2)
    for (const run of results) {
      expect(run.ended).toBe('error')
      expect(said(run)[0]).toMatch(/cannot be made: .*not written yet/)
    }
  })

  test.each(['gemini', 'openai'] as const)('a request of %s that is neither read to its end nor aborted', async (engine) => {
    const waits = scriptOf({ hops: [[{ say: ['One '] }, { wait: 'model' }]], steps: [{ user: 'hello' }, { interrupt: true }] })
    expect(said(await runScript(sdk, waits, engine))).toEqual([])
    const noSignal = await runScript(await miniSdk({ noSignal: true }), waits, engine)
    expect(said(noSignal)).toEqual([expect.stringMatching(/request 1 neither read/)])

    const calls = scriptOf({ hops: [[{ call: 'ping' }, { say: ['One.'] }], [{ say: ['Two.'] }]] })
    const leaves = await runScript(await miniSdk({ leavesEarly: true }), calls, engine)
    // Leaving the iteration stops a request of OpenAI's package. It does not stop one of Google's.
    expect(said(leaves)).toEqual(engine === 'gemini' ? [expect.stringMatching(/request 1 neither read/)] : [])
  })

  test('a user message while the turn before still goes on', async () => {
    const script = scriptOf({ hops: [[{ wait: 'model' }]], steps: [{ user: 'one' }, { user: 'two' }, { open: 'model' }] })
    const run = await runScript(sdk, script, 'gemini')
    expect(said(run)[0]).toMatch(/two turns at once/)
    const cut = scriptOf({ hops: [[{ wait: 'model' }]], steps: [{ user: 'one' }, { interrupt: true }, { user: 'two' }] })
    expect(said(await runScript(sdk, cut, 'gemini'))).toEqual([])
  })

  test.each([
    [{ steps: [{ wave: true }] }, /does not have the step wave/],
    [{ steps: [{ user: 'a', open: 'b' }] }, /exactly one action/],
    [{ steps: [{ finalize: { unit: 1 } }] }, /never began/],
  ])('a step that it cannot do: %j', async (parts, problem) => {
    expect(said(await runScript(sdk, scriptOf(parts), 'openai'))[0]).toMatch(problem)
  })

  test('a script that is not one', () => {
    expect(() => scriptOf({ steps: [] })).toThrow(/steps/)
    expect(() => scriptOf({ engines: ['other'] })).toThrow(/engine/)
    expect(() => readScript('{"name": "a"}', 'b')).toThrow(/its name/)
  })

  // It starts Node twice, which takes seconds on a busy machine.
  test('nothing ran, or not everything would be written', { timeout: 60_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'contract-'))
    try {
      const run = (...args: string[]) => spawnSync(process.execPath, [join(BENCH, 'runners/contract.ts'), ...args], { encoding: 'utf8' })
      writeFileSync(join(dir, 's.json'), '{"name": "s", "hops": [], "steps": [{"user": "a"}], "brain": {"sync_tool": true}}')
      const out = join(dir, 'out.json')
      const nothing = run('--scripts', dir, '--out', out)
      expect(nothing.status).not.toBe(0)
      expect(nothing.stderr).toMatch(/nothing ran/)
      expect(existsSync(out)).toBe(false)
      expect(run('--script', 's').stderr).toMatch(/need --show or --out/)
    } finally {
      rmSync(dir, { recursive: true })
    }
  })
})

describe('the conversation, a line per part', () => {
  test('Gemini', () => {
    expect(geminiContext([
      { role: 'user', parts: [{ text: 'hi' }] },
      { role: 'model', parts: [{ text: 'Hm', thought: true }, { functionCall: { name: 'show', args: { b: 1, a: 'é' } } }] },
      { role: 'user', parts: [{ functionResponse: { name: 'show', response: { error: null, result: 1 } } }] },
      { role: 'model', parts: [] },
    ])).toEqual(['user: hi', 'model: Hm', 'call: show{"a": "\\u00e9", "b": 1}', 'result: show -> None', 'model: '])
  })
  test('OpenAI, where a result is JSON text', () => {
    expect(openaiContext([
      { role: 'model', parts: [{ type: 'reasoning' }, { type: 'function_call', call_id: 'c', name: 'show', arguments: '{"a": 1.0}' }] },
      { role: 'results', parts: [{ type: 'function_call_output', call_id: 'c', output: '{"result":[1.0,NaN,"it\'s"]}' }] },
      { role: 'model', parts: [{ type: 'function_call', call_id: 'd', name: 'show', arguments: 'broken' }] },
    ])).toEqual(['call: show{"a": 1.0}', 'result: show -> [1.0, nan, "it\'s"]', 'call: show"broken"'])
  })
})

test("Python's text of a value", () => {
  // From Python 3.12: str(json.loads(text)).
  const values: [string, string][] = [
    ['1e+20', '1e+20'], ['1e16', '1e+16'], ['1e15', '1000000000000000.0'], ['0.0001', '0.0001'], ['0.00001', '1e-05'],
    ['-0.0', '-0.0'], ['1.5e-7', '1.5e-07'], ['1e100', '1e+100'], ['12345678901234567890', '12345678901234567890'], ['-0', '0'],
    ['{"a": null, "b": [true, "x"], "a": 2.0}', "{'a': 2.0, 'b': [True, 'x']}"], ['"as it is"', 'as it is'],
  ]
  for (const [text, python] of values) expect(pyStr(parseJson(text))).toBe(python)
  expect(pyDumps({ b: [NaN, -Infinity], a: 0.5 })).toBe('{"a": 0.5, "b": [NaN, -Infinity]}')
  expect(pyStr([3, -0, 1e21, 0.1])).toBe('[3, -0.0, 1e+21, 0.1]')
})
