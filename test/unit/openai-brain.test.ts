/**
 * Port of `unit/test_openai_brain.py`: OpenAI's half of the brain. The real `openai` package asks a server on this
 * machine, where Python has a scripted client.
 */
import { afterEach, expect, test } from 'vitest'
import { ToolChoice } from '../../src/openai/index.ts'
import { usageOf } from '../../src/openai/stream.ts'
import { ApiServer, ask, call, done, Guide, heard, say, thought, turnsOf, type Answer } from '../support/openai-model.ts'
import { drain, quietSession } from '../support/voice-model.ts'
import type { OpenAIBrainOptions } from '../../src/openai/index.ts'

const servers: ApiServer[] = []
afterEach(() => { for (const server of servers.splice(0)) server.close() })

async function guide(answers: Answer[], options: Partial<OpenAIBrainOptions> = {}) {
  const server = new ApiServer(answers)
  servers.push(server)
  const brain = new Guide(await server.client(), options)
  return { brain, bodies: () => server.asked.map(({ body }) => body) }
}

const PRICING = '{"section": "pricing"}'

test('the request keeps the conversation here', async () => {
  const { brain, bodies } = await guide([[...say('Hi.'), done()]], { reasoning: 'low' })
  await ask(brain)
  const [body] = bodies()
  expect(brain.provider).toBe('openai')
  expect(body).toMatchObject({
    store: false, instructions: 'be brief', reasoning: { effort: 'low' }, include: ['reasoning.encrypted_content'],
    input: [{ role: 'user', content: 'hello' }], tool_choice: 'auto',
  })
  expect(body).not.toHaveProperty('previous_response_id')
})

test('a tool is declared flat', async () => {
  const { brain, bodies } = await guide([[...say('Hi.'), done()]])
  await ask(brain)
  const tools = bodies()[0]!['tools'] as { name: string; description: string; parameters: Record<string, never> }[]
  expect(tools.map(({ name }) => name)).toEqual(['open_section', 'where', 'label'])
  expect(tools[0]).toMatchObject({
    description: 'Open a section.', parameters: { properties: { section: { enum: ['pricing', 'security'] } }, required: ['section'] },
  })
  expect(tools[1]!.parameters['properties']).toEqual({})
})

test('no reasoning setting sends none', async () => {
  const { brain, bodies } = await guide([[...say('Hi.'), done()]])
  await ask(brain)
  expect(bodies()[0]).not.toHaveProperty('reasoning')
  expect(bodies()[0]).not.toHaveProperty('include')
})

test('options reach every request', async () => {
  const { brain, bodies } = await guide([[call('where'), done()], [...say('Hi.'), done()]], { options: { prompt_cache_key: 'a-key' } })
  await ask(brain)
  expect(bodies().map((body) => body['prompt_cache_key'])).toEqual(['a-key', 'a-key'])
})

test('the choice of tools is the API\'s', async () => {
  const { brain, bodies } = await guide([[...say('Ok.'), done()], [call('open_section', PRICING), done()]])
  await drain(brain.respondWith(quietSession, { tools: ToolChoice.NONE }))
  await drain(brain.respondWith(quietSession, { tools: ToolChoice.only('open_section') }))
  expect(bodies().map((body) => body['tool_choice'])).toEqual(['none', { type: 'function', name: 'open_section' }])
})

test('speech goes out before the call, and the result is filed', async () => {
  const { brain, bodies } = await guide([[...say('Opening ', 'it now.'), call('open_section', PRICING), done()]])
  expect(await ask(brain)).toEqual(['[', 'Opening ', 'it now.', ']'])
  expect(brain.ran).toEqual(['open:pricing'])
  // One request: the result waits for the caller's next message.
  expect(bodies()).toHaveLength(1)
  expect(turnsOf(brain).map(({ role }) => role)).toEqual(['user', 'model', 'results'])
})

test('the conversation goes back as items of the API', async () => {
  const { brain, bodies } = await guide([
    [thought(), ...say('Opening it.'), call('open_section', PRICING), done()],
    [...say('Sure.'), done()],
  ])
  await ask(brain)
  heard(brain, 'Opening it.')
  await ask(brain, 'thanks')
  expect(bodies()[1]!.input).toEqual([
    { role: 'user', content: 'hello' },
    { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'opaque' },
    { role: 'assistant', content: 'Opening it.' },
    { type: 'function_call', call_id: 'c1', name: 'open_section', arguments: PRICING },
    { type: 'function_call_output', call_id: 'c1', output: '{"result":"ok"}' },
    { role: 'user', content: 'thanks' },
  ])
})

test('what was heard cuts the reply, and drops reasoning that is left with nothing', async () => {
  const { brain, bodies } = await guide([[thought(), ...say('One. ', 'Two. ', 'Three.'), done()], [...say('Ok.'), done()]])
  await ask(brain)
  heard(brain, '', 'One. Two. Three.')
  await ask(brain, 'again')
  expect(bodies()[1]!.input).toEqual([{ role: 'user', content: 'hello' }, { role: 'user', content: 'again' }])
})

test('what was heard stays', async () => {
  const { brain, bodies } = await guide([[...say('One. ', 'Two. ', 'Three.'), done()], [...say('Ok.'), done()]])
  await ask(brain)
  heard(brain, 'One. Tw', 'One. Two. Three.')
  await ask(brain, 'again')
  expect(bodies()[1]!.input[1]).toEqual({ role: 'assistant', content: 'One. Tw' })
})

test('a tool with needsResultNow asks again with its result', async () => {
  const { brain, bodies } = await guide([[call('where'), done()], [...say('You are on pricing.'), done()]])
  expect(await ask(brain)).toEqual(['[', 'You are on pricing.', ']'])
  expect(brain.ran).toEqual(['where'])
  expect(bodies()[1]!.input.at(-1)).toEqual({ type: 'function_call_output', call_id: 'c1', output: '{"result":"on pricing"}' })
})

test('bad arguments go back to the model as an error', async () => {
  const { brain } = await guide([[call('open_section', '{"section": "nowhere"}'), done()]])
  await ask(brain)
  expect(brain.ran).toEqual([])
  expect(turnsOf(brain).at(-1)!.parts[0]).toMatchObject({ output: expect.stringMatching(/^\{"error":"invalid arguments: section: /) as string })
})

test('a refusal is spoken', async () => {
  const { brain } = await guide([[{ type: 'response.refusal.delta', delta: "I can't help with that." }, done()]])
  expect(await ask(brain)).toEqual(['[', "I can't help with that.", ']'])
})

test('usage counts the reasoning apart from the output', () => {
  expect(usageOf({
    input_tokens: 5000, input_tokens_details: { cached_tokens: 4096, cache_write_tokens: 900 },
    output_tokens: 60, output_tokens_details: { reasoning_tokens: 20 },
  })).toEqual({ input: 5000, cachedInput: 4096, cacheWrite: 900, output: 40, reasoning: 20 })
})

test('a response that failed throws', async () => {
  const { brain } = await guide([[{ type: 'response.failed', response: { error: { code: 'server_error', message: 'down' } } }]])
  await expect(ask(brain)).rejects.toThrow('the response of OpenAI failed: server_error.')
})
