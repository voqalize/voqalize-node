/**
 * Port of `unit/test_turn_steps.py`: the steps of a turn on the wire, from the voice core and from
 * `reportStep`. The model is scripted, so that Gemini leaves out a count of zero is for its builder.
 */
import { expect, test } from 'vitest'
import { Unsupported } from '../../src/index.ts'
import { ModelUsage } from '../../src/voice/index.ts'
import { SessionStartFrame, UserMessageFrame, type Frame } from '../../src/wire/frames.ts'
import { Capability } from '../../src/wire/vocabulary.ts'
import { ofKind, openAdapter, rest } from '../support/adapter.ts'
import { captureLogs, openSession } from '../support/session.ts'
import { ask, call, calls, chunk, Coach, done, quietSession, say, text } from '../support/voice-model.ts'
import { setVoiceClock } from '../../src/voice/internals.ts'

const stepsOf = (frames: readonly Frame[]) => ofKind(frames, 'TurnStepFrame')

async function open(brain: Coach, capabilities: Capability[]) {
  const call = openAdapter(brain)
  setVoiceClock(brain, call.clock)
  await call.adapter.handleFrame(new SessionStartFrame({ sessionId: 's', turnId: 1n, initJson: '{}', capabilities: new Set(capabilities) }))
  await rest()
  await call.adapter.handleFrame(new UserMessageFrame({ turnId: 2n, text: 'hello', language: '' }))
  await rest()
  return call
}

test('a turn reports each request and each tool as a step, on one timeline', async () => {
  let pass = (_ms: number): void => {}
  const after = (ms: number) => () => pass(ms)
  const brain = new Coach([
    [after(10), chunk(call('lookup')), after(5), done({ usage: new ModelUsage({ input: 100, cachedInput: 40, output: 5, reasoning: 2 }) })],
    [after(7), chunk(say('It is 42.')), after(3), done({ usage: new ModelUsage({ input: 150, cachedInput: 0, output: 4 }) })],
  ])
  const opened = openAdapter(brain)
  setVoiceClock(brain, opened.clock)
  pass = (ms) => opened.clock.moveTo(opened.clock.now() + ms)
  await opened.adapter.handleFrame(new SessionStartFrame({ sessionId: 's', turnId: 1n, initJson: '{}', capabilities: new Set([Capability.TURN_STEPS]) }))
  await opened.adapter.handleFrame(new UserMessageFrame({ turnId: 2n, text: 'hello', language: '' }))
  await rest()
  const none = { provider: '', counts: {}, firstOutputMs: null }
  expect(stepsOf(opened.frames)).toMatchObject([
    { ...none, turnId: 2n, kind: 'tool', name: 'lookup', startMs: 10, durationMs: 0 },
    {
      turnId: 2n, kind: 'model', name: 'a-model', provider: 'scripted', startMs: 0, durationMs: 15, firstOutputMs: 10,
      counts: { input_tokens: 100n, cached_input_tokens: 40n, output_tokens: 5n, reasoning_tokens: 2n },
    },
    {
      turnId: 2n, kind: 'model', provider: 'scripted', startMs: 15, durationMs: 10, firstOutputMs: 7,
      counts: { input_tokens: 150n, cached_input_tokens: 0n, output_tokens: 4n },
    },
  ])
})

test('counts that the model never reported stay out', async () => {
  const { frames } = await open(new Coach([text('Hi.')]), [Capability.TURN_STEPS])
  expect(stepsOf(frames)).toMatchObject([{ kind: 'model', counts: {} }])
})

test('nothing is sent to a Voqalize that does not record them, nor with reportSteps: false', async () => {
  expect(stepsOf((await open(new Coach([calls('ping')]), [])).frames)).toEqual([])
  expect(stepsOf((await open(new Coach([calls('ping')], { reportSteps: false }), [Capability.TURN_STEPS])).frames)).toEqual([])
})

test('a step that cannot be reported is logged, and the turn goes on', async () => {
  const { lines, stop } = captureLogs()
  const session = { ...quietSession, canReportSteps: true, reportStep: () => { throw new Error('no') } }
  expect(await ask(new Coach([[chunk(call('ping')), ...text('Hi.')]]), 'hello', session)).toEqual(['[', 'Hi.', ']'])
  stop()
  expect(lines.filter((line) => line.level === 'ERROR').map((line) => line.message)).toEqual([
    'turn: model=a-model could not report a tool step', 'turn: model=a-model could not report a model step',
  ])
})

test('times are whole numbers, a half to the even one, as in Python', async () => {
  const steps: { durationMs: number; firstOutputMs: number | null }[] = []
  const session = { ...quietSession, canReportSteps: true, reportStep: (step: never) => void steps.push(step) }
  for (const [first, whole] of [[0.5, 1], [1.5, 1], [2.4, 0.2]] as const) {
    const brain: Coach = new Coach([[() => clock(first), chunk(say('Hi.')), () => clock(whole), done()]])
    let now = 0
    setVoiceClock(brain, { now: () => now, wall: () => 0, setTimer: () => ({ cancel() {} }) })
    const clock = (ms: number): void => { now += ms }
    await ask(brain, 'hello', session as never)
  }
  expect(steps.map((step) => [step.firstOutputMs, step.durationMs])).toEqual([[0, 2], [2, 2], [2, 3]])
})

test('reportStep needs the capability', () => {
  const { session, sent } = openSession([])
  expect(session.canReportSteps).toBe(false)
  expect(() => session.reportStep({ kind: 'database', name: 'orders', durationMs: 5 }, { turnId: 1 })).toThrow(Unsupported)
  expect(sent).toEqual([])
})

test('reportStep outside a turn needs the id of its turn', () => {
  const { session, sent } = openSession()
  session.beganTurn(1)
  expect(() => session.reportStep({ kind: 'database', name: 'orders', durationMs: 5 })).toThrow(/outside a turn/)
  session.reportStep({ kind: 'database', name: 'orders', durationMs: 5, counts: { rows: 14 } }, { turnId: 1 })
  expect(sent).toMatchObject([
    { frame: 'TurnStepFrame', turnId: 1n, kind: 'database', name: 'orders', counts: { rows: 14n }, provider: '' },
  ])
})

test('a step without a start ended just now', async () => {
  const { session, sent, advance } = openSession()
  session.beganTurn(1)
  await advance(40)
  session.reportStep({ kind: 'http', name: 'weather', durationMs: 0 }, { turnId: 1 })
  session.reportStep({ kind: 'http', name: 'weather', durationMs: 15 }, { turnId: 1 })
  session.reportStep({ kind: 'http', name: 'weather', durationMs: 10 ** 6 }, { turnId: 1 })
  session.reportStep({ kind: 'mcp', name: 'calendar', durationMs: 30, startMs: 250 }, { turnId: 1 })
  expect(sent.map((frame) => (frame.frame === 'TurnStepFrame' ? frame.startMs : null))).toEqual([40, 25, 0, 250])
})

test('a step of a turn that the session never saw needs its start', () => {
  const { session } = openSession()
  expect(() => session.reportStep({ kind: 'http', name: 'weather', durationMs: 3 }, { turnId: 99 })).toThrow(/startMs|start_ms/)
})
