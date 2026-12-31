/** `OpenAIBrain` when something goes wrong, with the real `openai` package and a server on this machine. */
import { inspect } from 'node:util'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { z } from 'zod'
import type { ClientOptions, OpenAI } from 'openai'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import { setVoiceClock } from '../../src/voice/internals.ts'
import { tool, type OpenAIBrainOptions, type Tool } from '../../src/openai/index.ts'
import { stackOf } from '../../src/internal/safe-text.ts'
import type { LogRecord } from '../../src/internal/logger.ts'
import { UserMessageFrame } from '../../src/wire/frames.ts'
import { ofKind, rest, started } from '../support/adapter.ts'
import { ApiServer, ask, call, done, Guide, heard, itemDone, say, thought, turnsOf, type Answer, type ApiEvent } from '../support/openai-model.ts'
import { captureLogs } from '../support/session.ts'
import { gate, quietSession, settled, startTurn, steppedSession } from '../support/voice-model.ts'

const servers: ApiServer[] = []
let logs: ReturnType<typeof captureLogs>
const strays: unknown[] = []
const stray = (error: unknown): void => void strays.push(error)
beforeEach(() => {
  logs = captureLogs()
  process.on('unhandledRejection', stray)
})
afterEach(async () => {
  logs.stop()
  for (const server of servers.splice(0)) server.close()
  await settled()
  process.off('unhandledRejection', stray)
  expect(strays.splice(0)).toEqual([])
})

async function start(answers: Answer[], options: Partial<OpenAIBrainOptions> = {}, client: ClientOptions = {}) {
  const server = new ApiServer(answers)
  servers.push(server)
  return { server, brain: new Guide(await server.client(client), options) }
}
/** A turn as a call runs it, which can be cut. */
const turnOf = (brain: Guide, words = 'hello') => startTurn((turn) => brain.onUserMessage(quietSession, { text: words, language: '' }, turn))
const wordsOf = (brain: Guide): string[] =>
  turnsOf(brain).map(({ role, parts }) => `${role}: ${parts.map((p) => (p.type === 'text' ? p.text : p.type)).join('|')}`)
/** Everything that is logged above DEBUG, with the errors' own texts. */
const loud = (lines: readonly LogRecord[]): string =>
  lines.filter(({ level }) => level !== 'DEBUG').map(({ message, error }) => `${message} ${error === undefined ? '' : stackOf(error)}`).join('\n')
const OK: Answer = [...say('Ok.'), done()]

describe('a turn that is cut', () => {
  test('while the model writes: the request stops, and what was written stays', async () => {
    const { server, brain } = await start([[...say('One. '), new Promise(() => {})], OK])
    const turn = turnOf(brain)
    await new Promise<void>((resolve) => turn.onSpeech((s) => s.type === 'speechChunk' && resolve()))
    turn.cut()
    await turn.finished
    expect(await server.asked[0]!.leftEarly).toBe(true)
    expect([turn.how, turn.spoken()]).toEqual(['cut', ['[', 'One. ']])
    heard(brain, 'One.', 'One. ')
    await ask(brain, 'go on')
    expect(server.asked[1]!.body.input).toEqual([
      { role: 'user', content: 'hello' }, { role: 'assistant', content: 'One.' }, { role: 'user', content: 'go on' },
    ])
  })

  test('before the model answers', async () => {
    const { server, brain } = await start([[new Promise(() => {})]])
    const turn = turnOf(brain)
    const asked = await server.request(1)
    turn.cut()
    await turn.finished
    expect(await asked.leftEarly).toBe(true)
    expect(wordsOf(brain)).toEqual(['user: hello'])
    expect(logs.lines.filter(({ message }) => message.includes('failed'))).toEqual([])
  })

  test('while the package waits to try again: it gives up', async () => {
    const server = new ApiServer([{ status: 500, headers: { 'retry-after-ms': '60000' } }, OK])
    servers.push(server)
    const client = await server.client()
    const real = client.responses.create.bind(client.responses) as (...args: unknown[]) => Promise<unknown>
    const made: Promise<unknown>[] = []
    client.responses.create = ((...args: unknown[]) => (made.push(real(...args)), made[0])) as typeof client.responses.create
    const turn = turnOf(new Guide(client))
    await (await server.request(1)).leftEarly
    turn.cut()
    await turn.finished
    await expect(made[0]).rejects.toThrow('Request was aborted.')
    expect(server.asked).toHaveLength(1)
  })

  test('a stream that ends because it was aborted is not a finished one', async () => {
    const { brain } = await start([[...say('One. '), new Promise(() => {})]])
    const stop = new AbortController()
    const stream = (brain as unknown as { modelStream(c: object[], r: object, s: AbortSignal): AsyncIterable<object> })
      .modelStream([], (brain as unknown as { turnRequest(t: null): object }).turnRequest(null), stop.signal)[Symbol.asyncIterator]()
    await stream.next()
    const next = stream.next()
    stop.abort()
    await expect(next).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('what a request carries', () => {
  test('is fixed when it is asked: a finalize right after it changes only the next one', async () => {
    const { server, brain } = await start([[thought(), ...say('One. ', 'Two.'), done()], OK, OK])
    await ask(brain)
    const second = ask(brain, 'again')
    heard(brain, 'One.', 'One. Two.')
    await second
    await ask(brain, 'more')
    const replies = server.asked.map(({ body }) => body.input.find(({ role }) => role === 'assistant'))
    expect(replies).toEqual([undefined, { role: 'assistant', content: 'One. Two.' }, { role: 'assistant', content: 'One.' }])
  })

  test('an option that is undefined does not undo a setting, and the options are copied', async () => {
    const options: Record<string, unknown> = { store: undefined, service_tier: 'priority' }
    const { server, brain } = await start([OK], { options })
    options['service_tier'] = 'flex'
    await ask(brain)
    expect(server.asked[0]!.body).toMatchObject({ store: false, stream: true, service_tier: 'priority' })
  })

  test('two tools with one name are both told, and the last one runs', async () => {
    const { server, brain } = await start([[call('where'), done()], OK])
    const last = tool({ name: 'where', description: 'The last.', run: () => 'here' })
    Object.defineProperty(brain, 'tools', { value: [brain.where, last] })
    await ask(brain)
    expect((server.asked[0]!.body['tools'] as { description: string }[]).map(({ description }) => description)).toEqual(['Where they are.', 'The last.'])
    expect(turnsOf(brain).at(-1)!.parts).toEqual([{ type: 'function_call_output', call_id: 'c1', output: '{"result":"here"}' }])
  })
})

test('C8: the schema of a result is not told, as OpenAI has no place for it', async () => {
  const { server, brain } = await start([OK])
  const options = { name: 'count', description: 'Count.', run: () => 1 }
  Object.defineProperty(brain, 'tools', { value: [tool({ ...options, output: z.int().describe('How many.') }), tool(options)] })
  await ask(brain)
  const [withOutput, without] = server.asked[0]!.body['tools'] as object[]
  expect(withOutput).toEqual(without)
  expect(JSON.stringify(withOutput)).not.toContain('How many.')
})

test('C9: a tool whose input contains itself ends the turn before any request', async () => {
  interface Tree { name: string; children: Tree[] }
  const Tree: z.ZodType<Tree> = z.object({ name: z.string(), get children() { return z.array(Tree) } })
  const { server, brain } = await start([])
  const plant: Tool = tool({ name: 'plant', description: 'Plant a tree.', input: Tree, run: () => 'ok' })
  Object.defineProperty(brain, 'tools', { value: [brain.where, plant] })
  const steps: unknown[] = []
  const turn = startTurn((of) => brain.onUserMessage(steppedSession(steps), { text: 'hello', language: '' }, of))
  await turn.finished
  expect([turn.how, turn.out, steps, server.asked]).toEqual(['failed', [], [], []])
  expect((turn.error as Error).message).toMatch(/^tool\('plant'\): its input contains itself, which OpenAIBrain cannot declare/)
  expect(logs.lines.filter(({ message }) => message.startsWith('turn:'))).toEqual([])
  expect(wordsOf(brain)).toEqual(['user: hello'])
})

describe('D5: an odd result of a tool does not fail the turn', () => {
  const circle: Record<string, unknown> = { good: 1 }
  circle['self'] = circle
  let deep: unknown = 1
  for (let i = 0; i < 300; i++) deep = [deep]
  test.each<[string, unknown, RegExp]>([
    ['a value that contains itself', circle, /^\{"result":\{"good":1,"self":"\[left out: already shown elsewhere in this result\]"\}\}$/],
    ['more than 254 levels', { good: 1, deep }, /^\{"result":\{"good":1,"deep":\[{252}"\[left out: nested too deeply\]"\]{252}\}\}$/],
    ['bytes that are no UTF-8', { good: 1, raw: new Uint8Array([97, 255]) }, /^\{"result":\{"good":1,"raw":"a\ufffd"\}\}$/],
    ['half an emoji', { good: 1, text: '😀'.slice(0, 1) }, /^\{"result":\{"good":1,"text":"\ufffd"\}\}$/],
  ])('%s: the rest is told, and every later request can be sent', async (_, result, output) => {
    const { server, brain } = await start([[...say('Wait. '), call('odd'), done()], OK, OK])
    Object.defineProperty(brain, 'tools', { value: [tool({ name: 'odd', description: '', needsResultNow: true, run: () => result })] })
    expect((await ask(brain)).join('')).toContain('Ok.')
    await ask(brain, 'again')
    for (const { body } of server.asked.slice(1)) {
      expect(body.input).toContainEqual({ type: 'function_call_output', call_id: 'c1', output: expect.stringMatching(output) as string })
      expect(JSON.stringify(body)).not.toMatch(/\\ud[89a-f]/)
    }
    expect(server.asked).toHaveLength(3)
  })

  test('nor does half an emoji in the error of a tool', async () => {
    const { brain } = await start([[call('odd'), done()], OK])
    Object.defineProperty(brain, 'tools', { value: [tool({ name: 'odd', description: '', run: () => { throw new Error('no \ud83d') } })] })
    await ask(brain)
    expect(turnsOf(brain).at(-1)!.parts).toEqual([{ type: 'function_call_output', call_id: 'c1', output: '{"error":"no \ufffd"}' }])
  })
})

describe('errors of the package', () => {
  const SECRET = 'my number is 555'

  test.each([400, 401])('C3: a refused request (%i) is not tried again, and is told without what was said', async (status) => {
    const body = { error: { message: `bad: ${SECRET}, key test-key`, code: 'invalid_value', type: 'invalid_request_error' } }
    const { server, brain } = await start([{ status, body }])
    const error = await ask(brain, SECRET).catch((thrown: unknown) => thrown as Error & { status: number })
    const name = status === 400 ? 'BadRequestError' : 'AuthenticationError'
    expect(error).toMatchObject({ name, message: `the request to OpenAI failed: ${status} invalid_value. What it said is logged at DEBUG`, status })
    expect(stackOf(error)).not.toMatch(/555|test-key/)
    expect((error as Error).cause).toBeUndefined()
    expect(loud(logs.lines)).not.toMatch(/555|test-key/)
    const [line] = logs.lines.filter(({ message }) => message.startsWith('openai: '))
    expect(line).toMatchObject({ level: 'DEBUG', message: expect.stringContaining(`${SECRET}, key ***`) as string })
    expect(server.asked).toHaveLength(1)
  })

  test('a refused request is no error event, whatever its body calls itself', async () => {
    const { brain } = await start([{ status: 400, body: { error: { type: 'error', message: SECRET, code: 'odd' } } }])
    await expect(ask(brain)).rejects.toMatchObject({ name: 'BadRequestError', status: 400, message: 'the request to OpenAI failed: 400 odd. What it said is logged at DEBUG' })
  })

  test('a count that is no number is left out, also of the log', async () => {
    const { brain } = await start([[...say('Ok.'), done({ input_tokens: SECRET, output_tokens: SECRET, output_tokens_details: { reasoning_tokens: SECRET } })]])
    await ask(brain)
    expect(loud(logs.lines)).toContain('turn: model=')
    expect(loud(logs.lines)).not.toMatch(/555|NaN/)
  })

  test('a text in the place of the reasoning tokens does not spoil the output tokens', async () => {
    const { brain } = await start([[...say('Ok.'), done({ input_tokens: 7, output_tokens: 60, output_tokens_details: { reasoning_tokens: SECRET } })]])
    await ask(brain)
    expect(loud(logs.lines)).toContain('output=60 thoughts=0')
    expect(loud(logs.lines)).not.toMatch(/555|NaN/)
  })

  test('a code that is a sentence is left out', async () => {
    const { brain } = await start([{ status: 400, body: { error: { message: 'x', code: SECRET } } }])
    await expect(ask(brain)).rejects.toThrow(/failed: 400\. What/)
  })

  test('the package tries three times, as in Python', async () => {
    const busy: Answer = { status: 429, headers: { 'retry-after-ms': '1' } }
    const good = await start([busy, busy, OK])
    expect(await ask(good.brain)).toEqual(['[', 'Ok.', ']'])
    expect(good.server.asked).toHaveLength(3)
    const bad = await start([busy, busy, busy, OK])
    await expect(ask(bad.brain)).rejects.toMatchObject({ name: 'RateLimitError', status: 429 })
    expect(bad.server.asked).toHaveLength(3)
  })

  test('a connection that breaks ends the turn, and what was said stays', async () => {
    const written = gate()
    const { server, brain } = await start([[...say('One. '), written.promise, 'break'], OK])
    const turn = turnOf(brain)
    await new Promise<void>((resolve) => turn.onSpeech((s) => s.type === 'speechChunk' && resolve()))
    written.resolve()
    await turn.finished
    expect(turn.how).toBe('failed')
    expect((turn.error as Error).message).toMatch(/^the request to OpenAI failed/)
    expect(server.asked).toHaveLength(1)
    expect(wordsOf(brain)).toEqual(['user: hello', 'model: One. '])
  })

  test('an event that is no JSON ends the turn', async () => {
    const { brain } = await start([[`data: {"a": "${SECRET}\n\n`]])
    const error = await ask(brain).catch((thrown: unknown) => thrown as Error)
    expect(stackOf(error)).toMatch(/the request to OpenAI failed/)
    expect(stackOf(error)).not.toContain('555')
  })

  test('an error inside an event is one of the package', async () => {
    const { brain } = await start([[{ type: 'error', error: { message: SECRET, code: 'server_error' } }]])
    await expect(ask(brain)).rejects.toThrow('the request to OpenAI failed: server_error. What')
  })

  test('a network that is not there says so', async () => {
    const { server, brain } = await start([], {}, { maxRetries: 0 })
    server.close()
    await expect(ask(brain)).rejects.toMatchObject({ name: 'APIConnectionError', message: expect.stringContaining('failed: ECONNREFUSED. What') as string })
  })

  test('the package\'s own timeout is a failed turn and no cut', async () => {
    const { brain } = await start([{ wait: true }], {}, { timeout: 30, maxRetries: 0 })
    const turn = turnOf(brain)
    await turn.finished
    expect([turn.how, (turn.error as Error).name, (turn.error as Error).message]).toEqual([
      'failed', 'TimeoutError', 'the request to OpenAI was stopped: it took longer than the timeout of the client',
    ])
  })

  test('through the adapter: the turn is logged as failed, without words or key, and the next one works', async () => {
    const { brain } = await start([[...say('Well, '), `data: {"broken": "${SECRET}\n\n`], OK])
    const { adapter, frames } = await started(brain)
    for (const turnId of [2n, 3n]) {
      await adapter.handleFrame(new UserMessageFrame({ turnId, text: SECRET }))
      const over = turnId === 2n ? () => loud(logs.lines).includes('turn 2 failed') : () => ofKind(frames, 'SpeechEndFrame').length === 2
      while (!over()) await rest(1)
    }
    expect(ofKind(frames, 'SpeechChunkFrame').map(({ text }) => text)).toEqual(['Well, ', 'Ok.'])
    expect(loud(logs.lines)).toContain('the request to OpenAI failed')
    expect(loud(logs.lines)).not.toMatch(/555|test-key/)
  })

  test.each<[string, ApiEvent, string]>([
    ['response.failed', { type: 'response.failed', response: { error: { code: 'server_error', message: `bad: ${SECRET}, key test-key` } } }, 'the response of OpenAI failed: server_error.'],
    ['an error event', { type: 'error', code: 'rate_limit_exceeded', message: `bad: ${SECRET}, key test-key` }, 'the stream of OpenAI failed: rate_limit_exceeded.'],
  ])('D4: the text of %s is at DEBUG, its code at ERROR, and the peer gets neither', async (_, event, told) => {
    const { brain } = await start([[...say('Well, '), event]])
    const { adapter, frames } = await started(brain)
    await adapter.handleFrame(new UserMessageFrame({ turnId: 2n, text: 'hello' }))
    while (!loud(logs.lines).includes('turn 2 failed') || ofKind(frames, 'SpeechEndFrame').length === 0) await rest(1)
    expect(loud(logs.lines)).toContain(told)
    expect(loud(logs.lines)).not.toMatch(/555|test-key/)
    const [line] = logs.lines.filter(({ message }) => message.startsWith('openai: '))
    expect(line).toMatchObject({ level: 'DEBUG', message: expect.stringContaining(`${SECRET}, key ***`) as string })
    // The turn's steps are among the frames.
    expect(inspect(frames, { depth: 9 })).toContain('Well, ')
    expect(inspect(frames, { depth: 9 })).not.toMatch(/555|test-key|server_error|rate_limit/)
    expect(JSON.stringify(turnsOf(brain))).not.toMatch(/555|server_error|rate_limit/)
  })
})

test.each([undefined, null, {}, { responses: {} }, 'a key'])('without a client (%j) it says what to install', (client) => {
  expect(() => new Guide(client as unknown as OpenAI)).toThrow(/^OpenAIBrain needs a client, not .*: install the package openai and give it new OpenAI\(\{ apiKey \}\)$/)
})

test('a log of the brain does not show the key', async () => {
  const { brain } = await start([])
  expect(inspect(brain, { depth: 9, showHidden: true })).not.toContain('test-key')
})

test('what was said, the arguments and the results are never logged above DEBUG', async () => {
  const { brain } = await start([
    [thought(), ...say('Your number is 555.'), call('open_section', '{"section": "555"}'), call('label'), itemDone({ type: 'function_call', name: 'where', arguments: '["555"]' }), done()],
    OK,
  ])
  await ask(brain, 'mine is 555')
  expect(loud(logs.lines)).toMatch(/turn: model=a-model/)
  expect(loud(logs.lines)).not.toMatch(/555|Café/)
})

test('items may come in any order, and an answer may have no end', async () => {
  const { server, brain } = await start([[{ type: 'response.created' }, call('label', '{}', 'c1'), ...say('A'), thought('rs_1'), call('label', '{}', 'c2'), ...say('B')], OK])
  expect(await ask(brain)).toEqual(['[', 'A', 'B', ']'])
  heard(brain, 'AB')
  await ask(brain, 'again')
  expect(server.asked[1]!.body.input.map((item) => item['type'] ?? item['content'])).toEqual([
    'hello', 'function_call', 'AB', 'reasoning', 'function_call', 'function_call_output', 'function_call_output', 'again',
  ])
})

test('an answer without a final event that ends with [DONE] is whole', async () => {
  const { brain } = await start([[...say('One.'), 'data: [DONE]\n\n', new Promise(() => {})]])
  expect(await ask(brain)).toEqual(['[', 'One.', ']'])
})

test('the instructions can be read and changed', async () => {
  const { server, brain } = await start([OK])
  expect(brain.systemInstruction).toBe('be brief')
  brain.systemInstruction = 'be long'
  expect(brain.systemInstruction).toBe('be long')
  await ask(brain)
  expect(server.asked[0]!.body['instructions']).toBe('be long')
})

test('a call that the model wrote as text, beside a real one: only the real one stays', async () => {
  const { server, brain } = await start([[thought(), ...say('default_api:label{}'), call('label'), done()], OK, OK])
  await ask(brain)
  await ask(brain, 'again')
  const input = server.asked.at(-1)!.body.input
  expect(JSON.stringify(input)).not.toContain('default_api')
  expect(input.filter((item) => 'call_id' in item).map(({ type }) => type)).toEqual(['function_call', 'function_call_output'])
})

describe('an answer that stands still', () => {
  /** A brain whose client waits 200 ms for each event, with a clock that the test moves. */
  async function patient(answer: Answer, client: ClientOptions = {}) {
    const { server, brain } = await start([answer, OK], {}, { timeout: 200, maxRetries: 0, ...client })
    const clock = new FakeClock()
    setVoiceClock(brain, clock)
    return { server, brain, clock }
  }
  /** Until the brain waits for the next event. */
  const waits = async (clock: FakeClock, due: number): Promise<void> => {
    while (clock.nextDue() !== due) await rest(1)
  }

  test('ends the turn after the timeout of the client, as the package does before the headers', async () => {
    const { server, brain, clock } = await patient([...say('One. '), new Promise(() => {})])
    const turn = turnOf(brain)
    const spoken = new Promise<void>((resolve) => turn.onSpeech((s) => s.type === 'speechChunk' && resolve()))
    await spoken
    await waits(clock, 200)
    clock.moveTo(199)
    expect(clock.fireNext()).toBe(false)
    expect(clock.fireBy(200)).toBe(true)
    await turn.finished
    expect([turn.how, (turn.error as Error).name, (turn.error as Error).message]).toEqual([
      'failed', 'TimeoutError', 'the request to OpenAI was stopped: it took longer than the timeout of the client',
    ])
    expect(await server.asked[0]!.leftEarly).toBe(true)
    expect(clock.nextDue()).toBeNull()
    expect(server.asked).toHaveLength(1)
    expect(wordsOf(brain)).toEqual(['user: hello', 'model: One. '])
    expect(await ask(brain, 'again')).toEqual(['[', 'Ok.', ']'])
    expect(clock.nextDue()).toBeNull()
  })

  test('each event starts the wait anew, and the first one counts from the headers', async () => {
    const [first, second] = [gate(), gate()]
    const { brain, clock } = await patient([first.promise, ...say('One. '), second.promise, ...say('Two.'), done()])
    const turn = turnOf(brain)
    await waits(clock, 200)
    clock.moveTo(150)
    first.resolve()
    await waits(clock, 350)
    clock.moveTo(340)
    second.resolve()
    await turn.finished
    expect([turn.how, turn.spoken()]).toEqual(['done', ['[', 'One. ', 'Two.', ']']])
    expect(clock.nextDue()).toBeNull()
  })

  test('C10: a comment that keeps the connection open does not prolong it', async () => {
    const [comment, read] = [gate(), gate()]
    const { brain, clock } = await patient([...say('One. '), comment.promise, ': keep-alive\n\n', new Promise(() => {})], {
      // Says when the package has the comment.
      fetch: async (url, init) => {
        const response = await fetch(url as string, init as RequestInit)
        const seen = new TransformStream<Uint8Array, Uint8Array>({
          transform(piece, to) {
            to.enqueue(piece)
            if (Buffer.from(piece).includes('keep-alive')) read.resolve()
          },
        })
        return new Response(response.body!.pipeThrough(seen), response)
      },
    })
    const turn = turnOf(brain)
    await new Promise<void>((resolve) => turn.onSpeech((s) => s.type === 'speechChunk' && resolve()))
    await waits(clock, 200)
    clock.moveTo(150)
    comment.resolve()
    await read.promise
    await rest(5)
    expect(clock.nextDue()).toBe(200)
    clock.moveTo(200)
    clock.fireBy(200)
    await turn.finished
    expect([turn.how, (turn.error as Error).name]).toEqual(['failed', 'TimeoutError'])
  })

  test('the time that the brain takes does not count', async () => {
    const { brain, clock } = await patient([...say('One. '), call('slow'), ...say('Two.'), done()])
    const running = gate()
    const result = gate()
    Object.defineProperty(brain, 'tools', {
      value: [tool({ name: 'slow', description: '', run: async () => { running.resolve(); await result.promise; return 'ok' } })],
    })
    const turn = turnOf(brain)
    await running.promise
    expect(clock.nextDue()).toBeNull()
    clock.moveTo(5000)
    result.resolve()
    await turn.finished
    expect([turn.how, turn.spoken()]).toEqual(['done', ['[', 'One. ', 'Two.', ']']])
  })

  test('a turn that is cut leaves no timer', async () => {
    const { brain, clock } = await patient([...say('One. '), new Promise(() => {})])
    const turn = turnOf(brain)
    await waits(clock, 200)
    turn.cut()
    await turn.finished
    while (clock.nextDue() !== null) await rest(1)
    expect(turn.how).toBe('cut')
    expect(logs.lines.filter(({ message }) => message.includes('failed'))).toEqual([])
  })

  test('a client that does not say how long waits 10 minutes', async () => {
    const clock = new FakeClock()
    const create = async () => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) })
    const brain = new Guide({ responses: { create } } as unknown as OpenAI)
    setVoiceClock(brain, clock)
    const turn = turnOf(brain)
    await waits(clock, 600_000)
    turn.cut()
  })

  test('without a timeout of its own the client waits 10 minutes', async () => {
    const { brain, clock } = await patient([new Promise(() => {})], { timeout: undefined })
    const turn = turnOf(brain)
    await waits(clock, 600_000)
    turn.cut()
  })
})

test('when the fetch of Node gives up, the log says so and does not blame the client', async () => {
  const cause = Object.assign(new Error('Headers Timeout Error'), { code: 'UND_ERR_HEADERS_TIMEOUT' })
  const { brain } = await start([], {}, { maxRetries: 0, fetch: () => Promise.reject(new TypeError('fetch failed', { cause })) })
  await expect(ask(brain)).rejects.toMatchObject({
    name: 'APIConnectionTimeoutError', message: 'the request to OpenAI failed: UND_ERR_HEADERS_TIMEOUT. What it said is logged at DEBUG',
  })
})

describe('a fetch of the developer that aborts', () => {
  const aborting = (stop: AbortController): ClientOptions['fetch'] =>
    (url, init) => fetch(url as string, { ...init, signal: AbortSignal.any([init!.signal!, stop.signal]) } as RequestInit)

  test('in the middle of the answer: the turn fails, as in Python', async () => {
    const stop = new AbortController()
    const { brain } = await start([[...say('One. '), new Promise(() => {})]], {}, { fetch: aborting(stop) })
    const turn = turnOf(brain)
    await new Promise<void>((resolve) => turn.onSpeech((s) => s.type === 'speechChunk' && resolve()))
    stop.abort()
    await turn.finished
    expect([turn.how, (turn.error as Error).name, (turn.error as Error).message]).toEqual([
      'failed', 'APIConnectionError', 'the request to OpenAI failed. What it said is logged at DEBUG',
    ])
    expect(logs.lines.some(({ level, message }) => level === 'DEBUG' && message.includes('the connection was aborted before the end'))).toBe(true)
  })

  test('after the last event: the answer is whole', async () => {
    const stop = new AbortController()
    const { brain } = await start([[...say('One.'), done({ input_tokens: 7 }), new Promise(() => {})]], {}, { fetch: aborting(stop) })
    const steps: unknown[] = []
    const turn = startTurn((of) => brain.onUserMessage(steppedSession(steps), { text: 'hello', language: '' }, of))
    await new Promise<void>((resolve) => turn.onSpeech((s) => s.type === 'speechChunk' && resolve()))
    for (let i = 0; i < 20; i++) await rest(1)
    stop.abort()
    await turn.finished
    expect([turn.how, turn.spoken()]).toEqual(['done', ['[', 'One.', ']']])
  })
})

test.each([
  [{ model: undefined }, 'OpenAIBrain needs model, a string, not undefined'],
  [{ systemInstruction: undefined }, 'OpenAIBrain needs systemInstruction, a string, not undefined'],
  [{ systemInstruction: null }, 'OpenAIBrain needs systemInstruction, a string, not null'],
])('plain JavaScript that forgets a setting is told which: %j', async (options, message) => {
  const client = await new ApiServer([]).client()
  expect(() => new Guide(client, options as never)).toThrow(new TypeError(message))
})

test('a line that is said and remembered is the model\'s own', async () => {
  const { server, brain } = await start([OK])
  for await (const _ of brain.sayLine('Welcome.', { remember: true })) { /* said */ }
  heard(brain, 'Welcome.')
  await ask(brain)
  expect(server.asked[0]!.body.input).toEqual([{ role: 'assistant', content: 'Welcome.' }, { role: 'user', content: 'hello' }])
})

test('a tool gets the signal of its turn, and a call that was cut leaves the conversation', async () => {
  const running = gate()
  let signal: AbortSignal | undefined
  const { server, brain } = await start([[...say('Wait. '), call('slow'), done()], OK])
  const slow = tool({
    name: 'slow', description: '', needsResultNow: true,
    run: (_, context) => {
      signal = context.signal
      running.resolve()
      return new Promise<string>(() => {})
    },
  })
  Object.defineProperty(brain, 'tools', { value: [slow] })
  const turn = turnOf(brain)
  await running.promise
  expect(signal!.aborted).toBe(false)
  turn.cut()
  await turn.finished
  expect(signal!.aborted).toBe(true)
  heard(brain, 'Wait.', 'Wait. ')
  await ask(brain, 'go on')
  expect(server.asked[1]!.body.input).toEqual([
    { role: 'user', content: 'hello' }, { role: 'assistant', content: 'Wait.' }, { role: 'user', content: 'go on' },
  ])
})
