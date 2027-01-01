/** Port of what `unit/test_openai_brain.py` says of a response with several messages: which of them is spoken. */
import { afterEach, expect, test } from 'vitest'
import { SpokenResponse } from '../../src/openai/response.ts'
import { chunksOf } from '../../src/openai/stream.ts'
import { ApiServer, ask, call, done, Guide, phased, say, thought, turnsOf, type Answer, type ApiEvent } from '../support/openai-model.ts'
import { quietSession, startTurn } from '../support/voice-model.ts'

const servers: ApiServer[] = []
afterEach(() => { for (const server of servers.splice(0)) server.close() })

async function guide(...answers: Answer[]) {
  const server = new ApiServer(answers)
  servers.push(server)
  return { server, brain: new Guide(await server.client()) }
}

const COMMENTARY = 'commentary'
const ANSWER = 'final_answer'
const OPEN = call('open_section', '{"section": "pricing"}')
const OK: Answer = [...say('Ok.'), done()]
const textOf = (brain: Guide): string =>
  turnsOf(brain).slice(1).flatMap(({ parts }) => parts.map((part) => (part.type === 'text' ? part.text : ''))).join('')

test.each<[string, ApiEvent[][], string]>([
  ['the same answer twice', [phased(0, COMMENTARY, 'It is ', 'ten.'), phased(1, ANSWER, 'It is ten.')], 'It is ten.'],
  ['an answer in other words', [phased(0, COMMENTARY, 'Which city?'), phased(1, ANSWER, 'I need a city.')], 'I need a city.'],
  ['an empty answer', [phased(0, COMMENTARY, 'Which city?'), phased(1, ANSWER)], 'Which city?'],
  ['a blank answer', [phased(0, COMMENTARY, 'Which city?'), phased(1, ANSWER, ' ', '\n')], 'Which city?'],
  // Spaces to Python, and not to JavaScript.
  ['an answer of separators', [phased(0, COMMENTARY, 'Which city?'), phased(1, ANSWER, '\x1c\x85')], 'Which city?'],
  // A space to JavaScript, and not to Python.
  ['an answer that opens with a byte order mark', [phased(0, ANSWER, 'One.'), phased(1, ANSWER, '\ufeffTwo.')], 'One. \ufeffTwo.'],
  ['an answer that opens with a blank', [phased(0, COMMENTARY, 'Which city?'), phased(1, ANSWER, '\n', 'In Pune.')], 'In Pune.'],
  ['commentary alone', [phased(0, COMMENTARY, 'Which ', 'city?')], 'Which city?'],
  ['commentary twice', [phased(0, COMMENTARY, 'One.'), phased(1, COMMENTARY, 'Two.')], 'Two.'],
  ['empty commentary after commentary', [phased(0, COMMENTARY, 'One.'), phased(1, COMMENTARY)], 'One.'],
  ['commentary after the answer', [phased(0, ANSWER, 'It is ten.'), phased(1, COMMENTARY, 'It is ten.')], 'It is ten.'],
  ['two answers', [phased(0, ANSWER, 'It is ten.'), phased(1, ANSWER, 'Or eleven.')], 'It is ten. Or eleven.'],
  ['no labels', [phased(0, null, 'It is ten.'), phased(1, null, 'Or ', 'eleven.')], 'It is ten. Or eleven.'],
  ['no labels, and a space of its own', [phased(0, null, 'It is ten.'), phased(1, null, ' Or eleven.')], 'It is ten. Or eleven.'],
  ['commentary, then no label', [phased(0, COMMENTARY, 'One.'), phased(1, null, 'Two.')], 'Two.'],
])('what is spoken of %s', async (_name, messages, spoken) => {
  const { brain } = await guide([...messages.flat(), done()])
  expect((await ask(brain)).join('')).toBe(`[${spoken}]`)
  // The conversation holds what was spoken, and nothing that was left out.
  expect(textOf(brain)).toBe(spoken)
})

test.each<[string, ApiEvent[]]>([['a final event', [done()]], ['no final event', []]])(
  'a line ahead of a call goes out ahead of it, with %s', async (_name, end) => {
    const { brain } = await guide([...phased(0, COMMENTARY, 'Opening it.'), OPEN, ...end])
    const ranAt: number[] = []
    const turn = startTurn((t) => brain.onUserMessage(quietSession, { text: 'open it', language: '' }, t))
    turn.onSpeech((s) => void (s.type === 'speechChunk' && ranAt.push(brain.ran.length)))
    await turn.finished
    expect(turn.spoken()).toEqual(['[', 'Opening it.', ']'])
    expect(ranAt).toEqual([0])
    expect(brain.ran).toEqual(['open:pricing'])
  })

test('an answer after a call replaces the line ahead of it, and the call still runs', async () => {
  const { brain, server } = await guide(
    [thought(), ...phased(1, COMMENTARY, 'It is ten.'), OPEN, ...phased(3, ANSWER, 'It is ten.'), done()], OK)
  expect(await ask(brain)).toEqual(['[', 'It is ten.', ']'])
  expect(brain.ran).toEqual(['open:pricing'])
  await ask(brain, 'again')
  const { input } = server.asked[1]!.body
  expect(input.map(({ type, role }) => type ?? role)).toEqual(['user', 'reasoning', 'function_call', 'assistant', 'function_call_output', 'user'])
  expect(input[3]).toEqual({ role: 'assistant', content: 'It is ten.', phase: ANSWER })
})

test.each([[ANSWER, 1], [null, 1], [COMMENTARY, 3]])('a message labelled %s goes out after %i pieces', (phase, pieces) => {
  const response = new SpokenResponse()
  let read = 0
  let first: number | null = null
  for (const event of [...phased(0, phase, 'It is ten. ', 'Shall I book it? ', 'It takes a minute.'), done()]) {
    if (event['type'] === 'response.output_text.delta') read++
    if (chunksOf(event, response).length > 0) first ??= read
  }
  expect(first).toBe(pieces)
})

test.each<[string, Answer]>([
  ['failed', [{ type: 'response.failed', response: { error: { code: 'server_error', message: 'down' } } }]],
  ['ended in an error', [{ type: 'error', code: 'x', message: 'down', param: null }]],
  ['lost its connection', ['break']],
])('held commentary is not spoken, and the call after it does not run, when the response %s', async (_name, end) => {
  const { brain } = await guide([...phased(0, COMMENTARY, 'Opening it.'), OPEN, ...end as ApiEvent[]], OK)
  await expect(ask(brain)).rejects.toThrow()
  expect(brain.ran).toEqual([])
  expect(textOf(brain)).toBe('')
  expect(await ask(brain, 'again')).toEqual(['[', 'Ok.', ']'])
})

test('a turn that is cut while commentary is held speaks nothing and runs nothing', async () => {
  const { brain, server } = await guide([...phased(0, COMMENTARY, 'Opening it.'), OPEN, new Promise(() => {})], OK)
  const turn = startTurn((t) => brain.onUserMessage(quietSession, { text: 'open it', language: '' }, t))
  const asked = await server.request(1)
  turn.cut()
  await turn.finished
  expect(await asked.leftEarly).toBe(true)
  expect(turn.spoken()).toEqual([])
  expect(brain.ran).toEqual([])
  expect(textOf(brain)).toBe('')
})

// OpenAI asks for the phase back on every message that it put one on.
test('what a message was goes back with it', async () => {
  const { brain, server } = await guide(
    [...phased(0, COMMENTARY, 'Let me look.'), OPEN, done()], [...phased(0, ANSWER, 'Here.'), done()], OK, OK)
  for (const words of ['open it', 'and?', 'thanks', 'bye']) await ask(brain, words)
  expect(server.asked[3]!.body.input.filter(({ role }) => role === 'assistant')).toEqual([
    { role: 'assistant', content: 'Let me look.', phase: COMMENTARY },
    { role: 'assistant', content: 'Here.', phase: ANSWER },
    // No label came with it, so none goes back.
    { role: 'assistant', content: 'Ok.' },
  ])
})
