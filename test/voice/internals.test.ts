/** What the adapters use of the voice core that no customer sees. */
import { expect, test } from 'vitest'
import { z } from 'zod'
import { appendMessage, detailsOf, historyOf, setVoiceClock, toolsByName } from '../../src/voice/internals.ts'
import { ModelPart, tool, type Tool } from '../../src/voice/index.ts'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import { ask, chunk, Coach, done, history, ScriptedBrain, text } from '../support/voice-model.ts'

const named = (name: string): Tool => tool({ name, description: '', run: () => 1 })

test('a message can be added as it is, and the next request has it', async () => {
  const brain = new Coach([text('Hi.')])
  const message = { role: 'results', parts: [{ type: 'other' }] }
  appendMessage(brain, message)
  expect(historyOf(brain)[0]).toBe(message)
  await ask(brain)
  expect(brain.client.requests[0]).toHaveLength(2)
})

test('an object that is no voice core is refused', () => {
  for (const use of [() => historyOf({}), () => setVoiceClock({}, new FakeClock())]) expect(use).toThrow(TypeError)
})

test('of two tools with one name the last one runs, as in Python', () => {
  const tools = [named('a'), named('b'), named('a')]
  expect([...toolsByName(tools)]).toEqual([['a', tools[2]], ['b', tools[1]]])
})

test.each([null, undefined, () => 1, {}, 'ping'])('%s among the tools is refused before any request', async (wrong) => {
  expect(() => toolsByName([wrong as unknown as Tool])).toThrow('tools must hold what tool() returns')
  class Wrong extends Coach { override get tools() { return [wrong as unknown as Tool] } }
  const brain = new Wrong([text('Hi.')])
  await expect(ask(brain)).rejects.toThrow(TypeError)
  expect([brain.client.requests, history(brain)]).toEqual([[], ['user: hello']])
})

test('a brain without tools of its own has none', () => {
  expect(new ScriptedBrain([]).tools).toEqual([])
})

test('a schema whose title is no text has none', () => {
  const input = z.object({}).meta({ title: 5 as unknown as string })
  expect(detailsOf(tool({ name: 'x', description: '', input, run: () => 1 })).title).toBeNull()
})

test('the words of a thought are never spoken, also when an adapter gives them as text', async () => {
  const thought = new ModelPart({ kind: 'thought', raw: { type: 'thought', text: 'hm' }, text: 'hm' })
  expect(await ask(new Coach([[{ ...chunk(), parts: [thought] }, ...text('Hi.')], [done()]]))).toEqual(['[', 'Hi.', ']'])
})
