/** The reference brain, against what Python's does with the same (`parity/python/reference.py`). */
import { readFileSync } from 'node:fs'
import { expect, test, vi } from 'vitest'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import { generatedPath } from '../../parity/runners/bench.ts'
import {
  ConformanceBrain,
  ConformanceState,
  conformanceState,
  COUNT_SLOWLY,
  OpenPanel,
  storyOpening,
} from '../../src/conformance/reference.ts'
import {
  Finalize,
  type ActionValue,
  type RTVIMessage,
  type Session,
  type Speech,
  type Turn,
} from '../../src/index.ts'
import type { Clock } from '../../src/internal/clock.ts'

type Log = unknown[][]
interface Python {
  greeting: string
  said: { text: string; log: Log; state: unknown }[]
  idle: { level: number; log: Log }[]
  app: {
    messages: { type: RTVIMessage['type']; data: unknown }[]
    heard: { heard: string; generated: string }[]
    log: Log
    state: unknown
  }
  open_panel: unknown
}
const python = JSON.parse(readFileSync(generatedPath('conformance', 'reference.json'), 'utf8')) as Python

/** A call that writes down what the brain asks of it. The other members are not there. */
function fakeSession(log: Log): Session {
  return {
    dispatch: (action: ActionValue) => {
      log.push(['dispatch', action.command, structuredClone(action.payload)])
    },
    cancelSpeech: (id: number) => {
      log.push(['cancel_speech', id])
      return Promise.resolve(new Finalize({ speechId: id, heard: 'Here ', generated: 'Here is a hint: ' }))
    },
  } as unknown as Session
}

const endless: Turn = { signal: new AbortController().signal, race: (work) => Promise.resolve(work) }

/** Writes a pause down and ends it at once. */
const noted = (log: Log): Clock => ({
  now: () => 0,
  wall: () => 0,
  setTimer: (fn, ms) => {
    log.push(['pause', ms])
    fn()
    return { cancel: () => {} }
  },
})

async function speak(events: AsyncGenerator<Speech, void, void>, log: Log): Promise<void> {
  let ids = 0
  try {
    for await (const event of events) {
      if (event.type === 'speechStart') {
        Object.assign(event, { speechId: ++ids })
        log.push(['start'])
      } else if (event.type === 'speechChunk') log.push(['chunk', event.text])
      else log.push(['end'])
    }
  } catch (error) {
    log.push(['raise', (error as Error).name, (error as Error).message])
  }
}

test.each(python.said)('told "$text", it does what Python\'s does', async ({ text, log, state }) => {
  const brain = new ConformanceBrain()
  const got: Log = []
  brain.clock = noted(got)
  await speak(brain.onUserMessage(fakeSession(got), { text, language: '' }, endless), got)
  expect(got).toEqual(log)
  expect(conformanceState(brain)).toEqual(state)
})

test('it greets, and answers silence with its level', async () => {
  const brain = new ConformanceBrain()
  expect(brain.greet(fakeSession([]))).toBe(python.greeting)
  expect(python.idle.length).toBeGreaterThan(0)
  for (const { level, log } of python.idle) {
    const got: Log = []
    await speak(brain.onUserIdle(fakeSession(got), { level, idleMs: 1500 }, endless), got)
    expect(got).toEqual(log)
  }
})

test("it records the app's messages and what was heard, and tells them when asked", () => {
  const brain = new ConformanceBrain()
  const log: Log = []
  const session = fakeSession(log)
  for (const { type, data } of python.app.messages) brain.onRtvi(session, { type, data, id: null })
  for (const fin of python.app.heard) brain.onFinalize(session, new Finalize({ speechId: 1, ...fin }))
  expect(log).toEqual(python.app.log)
  expect(conformanceState(brain)).toEqual(python.app.state)
})

test('its actions', () => {
  expect(OpenPanel({ foo: 'x' })).toEqual({
    type: 'action', command: 'open_panel', payload: python.open_panel, foo: 'x',
  })
  const recorded = { messages: [], appMessages: [{ name: 'tap', data: {} }], cancelled: [] }
  const state = ConformanceState(recorded)
  expect(state).toMatchObject({ type: 'action', ...recorded })
  expect(state.payload).toEqual({ messages: [], app_messages: recorded.appMessages, cancelled: [] })
  expect(storyOpening('x')).toBe('Once upon a time, the story of x. ')
})

test('what it has told does not change afterwards', () => {
  const brain = new ConformanceBrain()
  const state = conformanceState(brain)
  brain.onFinalize(fakeSession([]), new Finalize({ speechId: 1, heard: 'a', generated: 'a' }))
  expect(state.messages).toEqual([])
})

test('a cut turn ends its pause at once and leaves no timer', async () => {
  const brain = new ConformanceBrain()
  const clock = new FakeClock()
  brain.clock = clock
  const cut = Promise.withResolvers<never>()
  cut.promise.catch(() => {})
  const turn: Turn = { ...endless, race: (work) => Promise.race([work, cut.promise]) }
  const log: Log = []
  const done = speak(brain.onUserMessage(fakeSession(log), { text: COUNT_SLOWLY, language: '' }, turn), log)
  await vi.waitFor(() => {
    expect(clock.nextDue()).toBe(50)
  })
  cut.reject(new DOMException('cut', 'AbortError'))
  await done
  expect(clock.nextDue()).toBeNull()
  expect(log).toEqual([['start'], ['chunk', 'one. '], ['raise', 'AbortError', 'cut']])
})
