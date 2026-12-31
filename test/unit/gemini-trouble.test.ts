/** What Gemini and its package can do to a call: odd answers, errors, an answer without an end. */
import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { GoogleGenAI, type Content, type GenerateContentParameters } from '@google/genai'
import * as fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { z } from 'zod'
import { parseJson, type Json } from '../../parity/runners/lossless.ts'
import { ModelServer } from '../../parity/runners/scripted/model-server.ts'
import { Gates } from '../../parity/runners/scripted/brain.ts'
import { GeminiBrain, tool, type Tool } from '../../src/gemini/index.ts'
import { sendable } from '../../src/gemini/call.ts'
import { writeOutput } from '../../src/openai/output.ts'
import { errorText, type LogRecord } from '../../src/internal/logger.ts'
import { UserMessageFrame } from '../../src/wire/frames.ts'
import { ofKind, rest, started } from '../support/adapter.ts'
import { ask, askInTurn, calls, chunk, contents, done, GeminiCoach, history, text, type Chunk } from '../support/gemini-model.ts'
import { settled } from '../support/voice-model.ts'
import { captureLogs } from '../support/session.ts'

const KEY = 'test-key-that-nobody-may-read'
const SPOKEN = 'words of the caller'
let logs: ReturnType<typeof captureLogs>
const open: (() => Promise<unknown>)[] = []
beforeEach(() => { logs = captureLogs() })
afterEach(async () => {
  logs.stop()
  for (const close of open.splice(0)) await close()
})
const shown = (line: LogRecord): string => `${line.message}\n${'error' in line ? errorText(line.error) : ''}`
const above = (): string => logs.lines.filter(({ level }) => level !== 'DEBUG').map(shown).join('\n')
const debug = (): string => logs.lines.filter(({ level }) => level === 'DEBUG').map(shown).join('\n')

/** The real client, set to a server on this machine that answers with `respond`. */
async function served(respond: (response: ServerResponse) => void, options: { apiKey?: string; timeout?: number } = {}) {
  const gone: Promise<boolean>[] = []
  const server = createServer((request, response) => {
    gone.push(once(response, 'close').then(() => !response.writableEnded))
    request.resume().on('end', () => respond(response))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  open.push(async () => (server.closeAllConnections(), new Promise((resolve) => server.close(resolve))))
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const { apiKey = KEY, timeout } = options
  const client = new GoogleGenAI({ apiKey, vertexai: false, httpOptions: { baseUrl, ...(timeout !== undefined && { timeout }) } })
  return { gone, brain: new GeminiBrain({ client, systemInstruction: 'be brief', model: 'a-model' }) }
}
const events = (response: ServerResponse, ...chunks: (Chunk | string)[]): void => {
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const each of chunks) response.write(`data: ${typeof each === 'string' ? each : JSON.stringify(each)}\n\n`)
}
const failure = async (brain: GeminiBrain): Promise<Error & { status?: number }> =>
  ask(brain).then(() => expect.unreachable('the turn did not fail'), (error: Error) => error)

describe('an odd answer', () => {
  test.each<[string, Chunk[]]>([
    ['a blocked prompt', [{ promptFeedback: { blockReason: 'SAFETY' } } as Chunk]],
    ['no candidates', [{}, { candidates: [] }]],
    ['a candidate without content', [{ candidates: [{ finishReason: 'SAFETY' as never }] }]],
    ['content without parts', [{ candidates: [{ content: { role: 'model' } }] }, done()]],
    ['nulls', [{ candidates: [{ content: null, finishReason: null }], usageMetadata: null } as unknown as Chunk]],
    ['nothing at all', []],
  ])('%s is a silent turn, and is not asked for again', async (_, answer) => {
    const brain = new GeminiCoach([answer, text('never asked for')])
    expect(await ask(brain)).toEqual([])
    expect(history(brain)).toEqual(['user: hello'])
    expect(brain.scripted.requests).toHaveLength(1)
  })

  test('a part of an unknown kind is kept and goes back as it came, between the others', async () => {
    const parts = [
      { text: 'why', thought: true, thoughtSignature: 'c2ln' }, { executableCode: { code: '1+1' }, novelty: [1, null] },
      { text: 'Two.', thoughtSignature: 'c2lnMg==' }, { text: '', thoughtSignature: 'bGFzdA==' },
    ]
    const brain = new GeminiCoach([[...parts.map((part) => chunk([part as never])), done()], text('Yes.')])
    expect(await ask(brain)).toEqual(['[', 'Two.', ']'])
    await ask(brain)
    expect(brain.scripted.requests[1]![1]).toEqual({ role: 'model', parts })
  })
})

describe('what is sent', () => {
  test('is a copy, made before the package waits, down to the parts', async () => {
    const brain = new GeminiCoach([text('One.'), text('Two.')])
    await ask(brain)
    let sent: GenerateContentParameters | undefined
    const { models } = brain.scripted.client
    const stream = models.generateContentStream
    models.generateContentStream = async (params) => {
      sent = params
      // Now the caller turns out to have heard less, and an app message comes in.
      for (const { parts } of contents(brain)) if (parts?.[0]?.text !== undefined) parts[0].text = 'changed'
      contents(brain)[0]!.parts!.push({ text: 'more' })
      brain.appendNote('a note')
      return stream(params)
    }
    await ask(brain)
    expect((sent!.contents as Content[]).map(({ parts }) => parts!.map((part) => part.text))).toEqual([['hello'], ['One.'], ['hello']])
  })

  test('is what the package may change without a trace in the conversation', async () => {
    const brain = new GeminiCoach([text('One.'), text('Two.')])
    const { models } = brain.scripted.client
    const stream = models.generateContentStream
    models.generateContentStream = async (params) => {
      const given = await stream(params)
      for (const content of params.contents as Content[]) {
        content.role = 'system'
        content.parts![0]!.text = 'gone'
        content.parts!.length = 0
      }
      params.config!.systemInstruction = 'gone'
      return given
    }
    await ask(brain)
    expect(history(brain)).toEqual(['user: hello', 'model: One.'])
    expect(brain.systemInstruction).toBe('be brief')
  })

  test('systemInstruction counts from the next turn', async () => {
    class Changing extends GeminiCoach {
      override onPing() { return ((this.systemInstruction = 'be kind'), 'pong') }
    }
    const brain = new Changing([calls('ping', 'lookup'), text('Ok.'), text('Ok.')])
    await ask(brain)
    await ask(brain)
    expect(brain.scripted.configs.map((config) => config.systemInstruction)).toEqual(['be brief', 'be brief', 'be kind'])
    // Also where the request is nothing but the settings.
    class Bare extends GeminiCoach { override get tools() { return [] } }
    const bare = new Bare([])
    const request = bare.request()
    bare.systemInstruction = 'be kind'
    expect([request.systemInstruction, bare.request().systemInstruction]).toEqual(['be brief', 'be kind'])
  })
})

test('a result that JSON cannot hold becomes text, so that the next request can be written', async () => {
  const circle: Record<string, unknown> = {}
  circle['self'] = circle
  const results: [string, unknown][] = [
    ['big', { n: 10n ** 20n }], ['circle', circle], ['fn', function pick() { return 1 }], ['nothing', undefined], ['date', new Date(0)], ['map', { a: [1, 'b'] }],
    ['hostile', { toJSON() { throw new Error('no') }, toString() { throw new Error('no') } }],
  ]
  class Odd extends GeminiCoach {
    override get tools(): readonly Tool[] { return results.map(([name, value]) => tool({ name, description: '', run: () => value })) }
  }
  const brain = new Odd([calls(...results.map(([name]) => name)), text('Ok.')])
  await ask(brain)
  await ask(brain)
  const sent = JSON.parse(JSON.stringify(brain.scripted.requests[1]![2]!.parts)) as { functionResponse: { name: string; response: { result: unknown } } }[]
  expect(sent.map(({ functionResponse }) => [functionResponse.name, functionResponse.response.result])).toEqual([
    ['big', { n: '100000000000000000000' }], ['circle', { self: '[left out: already shown elsewhere in this result]' }], ['fn', '<function pick>'], ['nothing', null],
    ['date', '1970-01-01T00:00:00.000Z'], ['map', { a: [1, 'b'] }], ['hostile', '[left out: it could not be read]'],
  ])
})

describe('D6: an odd result of a tool, in the requests that the package of Google writes', () => {
  const HALF = '\ud83d'
  /** The part that answers the call, from the bodies of the request right after it and of the one after that. */
  async function told(run: () => unknown, call = '{"call": "odd"}', options: object = {}): Promise<unknown> {
    const hops = parseJson(`[[${call}], [{"say": ["Ok."]}], [{"say": ["Yes."]}]]`) as Json[]
    await using server = await ModelServer.start('gemini', hops, new Gates())
    const odd = tool({ name: 'odd', description: '', needsResultNow: true, run, ...options })
    class Odd extends GeminiBrain { override get tools(): readonly Tool[] { return [odd] } }
    const brain = new Odd({ client: server.client() as GoogleGenAI, systemInstruction: '', model: 'a-model' })
    // An unknown tool is not awaited, so there the next message is what asks again.
    const answers = [...await ask(brain), ...await ask(brain), ...await ask(brain)].join('')
    expect(answers).toContain('Ok.')
    const bodies = server.requests.slice(1).map(({ body }) => body as { contents: Content[] })
    expect(bodies.length).toBeGreaterThanOrEqual(2)
    for (const body of bodies) expect(JSON.stringify(body)).not.toMatch(/\\ud[89a-f]/)
    const found = bodies.map(({ contents: all }) => all.flatMap(({ parts }) => parts ?? []).find((part) => part.functionResponse)!.functionResponse!.response)
    for (const each of found) expect(each).toEqual(found[0])
    return found[0]
  }
  class Label {
    text = HALF
  }

  test.each<[string, () => unknown, unknown]>([
    ['a text', () => `a${HALF}`, 'a\ufffd'],
    ['a text deep inside, beside a whole emoji', () => ({ rows: [{ t: `😀${HALF}` }], good: 1 }), { rows: [{ t: '😀\ufffd' }], good: 1 }],
    ['the name of a field', () => ({ [HALF]: 1 }), { '\ufffd': 1 }],
    ['two names that become one: the last wins', () => ({ [HALF]: 1, '\ude00': 2 }), { '\ufffd': 2 }],
    ['a map', () => new Map([[HALF, HALF]]), { '\ufffd': '\ufffd' }],
    ['a set', () => new Set([HALF]), ['\ufffd']],
    ['an instance of a class', () => new Label(), { text: '\ufffd' }],
    ['an error that is returned', () => new Error(HALF), '\ufffd'],
    ['a text in a box', () => [new String(HALF)], ['\ufffd']],
    ['toJSON', () => ({ toJSON: () => HALF }), '\ufffd'],
    ['the name of a function', () => Object.defineProperty(() => 1, 'name', { value: HALF }), '<function \ufffd>'],
    ['the last text there is', () => Object.assign(Object.create({ toString: () => HALF }) as object), '\ufffd'],
  ])('half an emoji becomes U+FFFD: %s', async (_, run, result) => {
    expect(await told(run)).toEqual({ result })
  })

  test('half an emoji becomes U+FFFD: the error of a tool', async () => {
    expect(await told(() => { throw new Error(`no ${HALF}`) })).toEqual({ error: expect.stringMatching(/because of error no \ufffd$/) as string })
  })

  test('half an emoji becomes U+FFFD: arguments that are refused', async () => {
    const input = z.object({ name: z.string().refine(() => false, { error: `no ${HALF}` }) })
    expect(await told(() => 1, '{"call": "odd", "args": {"name": "x"}}', { input })).toEqual({ error: expect.stringMatching(/name: no \ufffd$/) as string })
  })

  test('an unknown tool is answered', async () => {
    expect(await told(() => 1, '{"call": "nope"}')).toEqual({ error: "there is no tool named 'nope'" })
  })

  const circle: Record<string, unknown> = { good: 1 }
  circle['self'] = [circle]
  let deep: unknown = 1
  for (let i = 0; i < 300; i++) deep = [deep]
  const mute = { toJSON() { throw new Error('no') }, toString() { throw new Error('no') } }
  const { proxy: revoked, revoke } = Proxy.revocable({}, {})
  revoke()
  const no = () => { throw new Error('no') }
  const closed = new Proxy({}, { get: no, ownKeys: no, getPrototypeOf: no })
  const thrower = { ok: 1, get bad(): never { throw new Error('no') } }
  test.each<[string, unknown, string]>([
    ['one that contains itself', circle, '{"good":1,"self":["[left out: already shown elsewhere in this result]"]}'],
    ['more than 254 levels', { good: 1, deep }, `{"good":1,"deep":${'['.repeat(252)}"[left out: nested too deeply]"${']'.repeat(252)}}`],
    ['a getter that throws', { good: 1, thrower }, '{"good":1,"thrower":{"ok":1,"bad":"[left out: it could not be read]"}}'],
    ['a toJSON that throws', { good: 1, bad: { toJSON() { throw new Error('no') } } }, '{"good":1,"bad":"[left out: it could not be read]"}'],
    ['a proxy that was revoked', [1, revoked], '[1,"[left out: it could not be read]"]'],
    ['the same object twice, which is no circle', [thrower, thrower], '[{"ok":1,"bad":"[left out: it could not be read]"},{"ok":1,"bad":"[left out: it could not be read]"}]'],
    ['the same object after a circle, once', [circle, thrower, thrower, circle], '[{"good":1,"self":["[left out: already shown elsewhere in this result]"]},{"ok":1,"bad":"[left out: it could not be read]"},"[left out: already shown elsewhere in this result]"]'],
  ])('the rest of a result is kept, as on OpenAI: %s', async (_, result, text) => {
    expect(JSON.stringify(await told(() => result))).toBe(`{"result":${text}}`)
    expect(writeOutput({ result })).toBe(`{"result":${text}}`)
  })

  test('of friends who list each other each is read and told once', () => {
    let reads = 0
    const friends = Array.from({ length: 50 }, (_, i) => ({ get name() { return reads++, `p${i}` }, friends: [] as object[] }))
    for (const one of friends) one.friends = friends.filter((other) => other !== one)
    for (const write of [() => JSON.stringify(sendable(friends)), () => writeOutput({ result: friends })]) {
      reads = 0
      const text = write()
      expect(reads).toBe(50)
      for (let i = 0; i < 50; i++) expect(text.split(`"p${i}"`)).toHaveLength(2)
      expect(text.length).toBeLessThan(50 * 50 * 60)
    }
  })

  test('what grows without a circle ends after a million values', () => {
    let doubled: unknown = 1
    for (let i = 0; i < 40; i++) doubled = [doubled, doubled]
    let made = 0
    const fresh = (): object => ({ toJSON: () => (made++, [fresh(), fresh()]) })
    expect(writeOutput({ result: doubled }).length).toBeLessThan(2 ** 25)
    expect(JSON.stringify(sendable(fresh())).length).toBeLessThan(2 ** 25)
    expect(made).toBeLessThan(2 * 1_001_000)
    const rows = Array.from({ length: 200_000 }, (_, i) => ({ i }))
    expect(JSON.stringify(sendable(rows))).toBe(JSON.stringify(rows))
  }, 60_000)

  test('random objects that point at each other are told in proportion to their links', () => {
    const graph = fc.integer({ min: 1, max: 30 }).chain((size) => fc.array(fc.record({
      links: fc.array(fc.nat(size - 1), { maxLength: 8 }), kind: fc.constantFrom('object', 'list', 'map', 'set'), throws: fc.boolean(),
    }), { minLength: size, maxLength: size }))
    fc.assert(fc.property(graph, fc.boolean(), (nodes, hasCircleFirst) => {
      const made = nodes.map(({ kind, throws }): object => {
        if (kind === 'list') return []
        if (kind === 'map') return new Map()
        if (kind === 'set') return new Set()
        return throws ? { get bad(): never { throw new Error('no') } } : {}
      })
      let links = 0
      nodes.forEach(({ links: to }, i) => to.forEach((target, k) => {
        links++
        const [from, item] = [made[i]!, made[target]!]
        if (Array.isArray(from)) from.push(item)
        else if (from instanceof Map) from.set(k, item)
        else if (from instanceof Set) from.add(item)
        else Object.assign(from, { [`l${k}`]: item })
      }))
      const root: unknown[] = []
      root.push(...(hasCircleFirst ? [root] : []), made)
      for (const text of [JSON.stringify(sendable(root)), writeOutput({ result: root })]) {
        expect(() => { JSON.parse(text) }).not.toThrow()
        // A random graph without a circle may tell a part again, as JSON does. One with a circle does not from there on.
        if (hasCircleFirst) expect(text.length).toBeLessThan(100 + 80 * (nodes.length + links))
      }
    }), { numRuns: 300 })
  })

  test('whatever a tool returns, the request can be written and holds no half emoji', () => {
    const odd = fc.constantFrom<unknown>(HALF, '\ude00', `😀${HALF}`, undefined, -0, NaN, 2n, () => 1, Symbol(HALF), new Error(HALF), new String(HALF),
      new Date(NaN), new Uint8Array([255]), new Label(), thrower, mute, Promise.resolve(HALF), circle, closed)
    const name = fc.oneof(fc.string({ unit: 'binary' }), fc.constantFrom(HALF, '\ude00', '__proto__', 'toJSON', 'length'))
    const { value } = fc.letrec((tie) => ({
      value: fc.oneof({ maxDepth: 4 }, odd, fc.string({ unit: 'binary' }), fc.double(), fc.array(tie('value'), { maxLength: 4 }), fc.dictionary(name, tie('value'), { maxKeys: 4 }),
        fc.array(fc.tuple(name, tie('value')), { maxLength: 4 }).map((entries) => new Map<unknown, unknown>(entries)),
        fc.array(tie('value'), { maxLength: 4 }).map((items) => new Set(items)),
        // Puts the holder into itself.
        fc.array(tie('value'), { maxLength: 3 }).map((items) => (items.push(items), items))),
    }))
    fc.assert(fc.property(value, (result) => {
      const written = JSON.stringify({ response: { result: sendable(result) } })
      expect(written).not.toMatch(/\\ud[89a-f]/)
      expect(written.isWellFormed()).toBe(true)
      expect(writeOutput({ result }).isWellFormed()).toBe(true)
    }), { numRuns: 1000 })
  })
})

describe('an error of the real package', () => {
  test('C3: of the API has its status and its code, and what it quotes is at DEBUG only', async () => {
    const { brain } = await served((response) => {
      response.writeHead(429, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { code: 429, message: `quota, for "${SPOKEN}" with ${KEY}`, status: 'RESOURCE_EXHAUSTED' } }))
    })
    const error = await failure(brain)
    expect([error.name, error.status, error.message]).toEqual([
      'ApiError', 429, 'the request to Gemini failed: 429 RESOURCE_EXHAUSTED. What it said is logged at DEBUG',
    ])
    expect(error.cause).toBeUndefined()
    expect(debug()).toContain(SPOKEN)
    expect(debug()).not.toContain(KEY)
  })

  test('through the adapter: the turn is logged as failed, without words or key, and the next one works', async () => {
    let asked = 0
    const { brain } = await served((response) => {
      if (asked++ === 0) events(response, ...text('Well, ').slice(0, 1), `{"broken": "${SPOKEN}`)
      else events(response, ...text('Better.'))
      response.end()
    })
    const { adapter, frames } = await started(brain)
    for (const turnId of [2n, 3n]) {
      await adapter.handleFrame(new UserMessageFrame({ turnId, text: SPOKEN }))
      const until = turnId === 2n ? () => above().includes('turn 2 failed') : () => ofKind(frames, 'SpeechEndFrame').length === 2
      while (!until()) await rest(1)
    }
    expect(ofKind(frames, 'SpeechChunkFrame').map((frame) => frame.text)).toEqual(['Well, ', 'Better.'])
    expect(above()).toContain('the request to Gemini failed')
    expect(above()).not.toContain(SPOKEN)
    expect(above()).not.toContain(KEY)
  })

  test('about the key does not show the key', async () => {
    const { brain } = await served(() => {}, { apiKey: `${KEY}\nx` })
    expect(JSON.stringify([(await failure(brain)).message, (await failure(brain)).stack])).not.toContain(KEY)
    expect(debug()).toContain('gemini: the request failed')
    expect(debug()).not.toContain(KEY)
  })

  test('of the network says which', async () => {
    const { brain } = await served((response) => {
      events(response, ...text('One ').slice(0, 1))
      setImmediate(() => response.destroy())
    })
    expect((await failure(brain)).message).toMatch(/^the request to Gemini failed/)
    expect(history(brain)).toEqual(['user: hello', 'model: One '])

    const closed = await served(() => {})
    await open.pop()!()
    const error = await failure(closed.brain)
    expect(error.message).toMatch(/^the request to Gemini failed: ECONNREFUSED\./)
  })

  test('for its own timeout is a failed turn and no cut', async () => {
    const { brain } = await served((response) => events(response), { timeout: 30 })
    const turn = askInTurn(brain)
    await turn.finished
    expect(turn.how).toBe('failed')
    expect((turn.error as Error).name).toBe('TimeoutError')
  })
})

test('an answer that never ends is cut at once, and the request is ended', async () => {
  const { brain, gone } = await served((response) => events(response, ...text('One ').slice(0, 1)))
  const turn = askInTurn(brain)
  await new Promise<void>((resolve) => turn.onSpeech((speech) => { if (speech.type === 'speechChunk') resolve() }))
  turn.cut()
  await settled()
  expect(turn.how).toBe('cut')
  expect(history(brain)).toEqual(['user: hello', 'model: One '])
  expect(await gone[0]).toBe(true)
  expect(debug()).not.toContain('gemini: the request failed')
})

test('a request that never answers is ended as well', async () => {
  let arrived = (): void => {}
  const there = new Promise<void>((resolve) => { arrived = resolve })
  const { brain, gone } = await served(() => arrived())
  const turn = askInTurn(brain)
  await there
  turn.cut()
  expect(await gone[0]).toBe(true)
  await settled()
  expect([turn.how, turn.spoken()]).toEqual(['cut', []])
})

test.each([undefined, null, {}, { models: {} }, 'a key'])('without a client (%j) it says what to install', (client) => {
  expect(() => new GeminiBrain({ client: client as unknown as GoogleGenAI, systemInstruction: '' })).toThrow(/install the package @google\/genai .* new GoogleGenAI\(\{ apiKey, apiVersion: 'v1beta' \}\)/)
})

class Closed {
  #inside = 1
  get inside() { return this.#inside }
}
const same = { rows: [1, null, { a: 'x' }], when: new Date(0), none: {} }

test.each<[string, unknown, unknown]>([
  ['a map', new Map<unknown, unknown>([['balance', 5], [2, new Map([['deep', true]])]]), { balance: 5, 2: { deep: true } }],
  ['a set', { ids: new Set(['a', 'b']) }, { ids: ['a', 'b'] }],
  ['bytes', new Uint8Array([104, 105]), 'hi'], // the text of the bytes, as on OpenAI (D7)
  ['an error', { failed: [new RangeError('no rows')] }, { failed: ['no rows'] }],
  ['a promise somebody forgot', { rows: Promise.resolve(1) }, { rows: '[object Promise]' }],
  ['an object that shows no fields', new Closed(), '[object Object]'],
  ['a function', function pick() {}, '<function pick>'],
  ['a number in a box', { n: new Number(3) }, { n: 3 }],
  ['a map named like a trap', new Map([['__proto__', 1]]), JSON.parse('{"__proto__": 1}')],
])('C1: a result of a tool is never empty to the model when it is not: %s', (_, result, expected) => {
  expect(JSON.stringify(sendable(result))).toBe(JSON.stringify(expected))
})

test('a result that JSON holds stays as it is, but is a copy', () => {
  expect(JSON.stringify(sendable(same))).toBe(JSON.stringify(same))
  expect(sendable([NaN, -0, undefined, () => 1, 2n, { a: undefined, f() {} }])).toEqual([NaN, -0, null, null, '2', {}])
  const rows = [{ name: 'tea' }]
  const copy = sendable(rows)
  rows[0]!.name = 'milk'
  rows.push({ name: 'more' })
  expect(copy).toEqual([{ name: 'tea' }])
  expect(sendable(null)).toBe(null)
  expect(sendable({})).toEqual({})
})

test('a count that is no number is left out, also of the log', async () => {
  const brain = new GeminiCoach([[...text('Ok.').slice(0, 1), { ...done(), usageMetadata: { promptTokenCount: SPOKEN, candidatesTokenCount: SPOKEN } } as unknown as Chunk]])
  await ask(brain)
  expect(above()).toContain('turn: model=')
  expect(above()).not.toContain(SPOKEN)
})

test('plain JavaScript that forgets the instructions is told so', () => {
  const client = new GoogleGenAI({ apiKey: KEY, vertexai: false })
  expect(() => new GeminiBrain({ client, systemInstruction: '', model: null } as never)).toThrow(new TypeError('GeminiBrain needs model, a string, not null'))
  expect(() => new GeminiBrain({ client } as never)).toThrow(new TypeError('GeminiBrain needs systemInstruction, a string, not undefined'))
})
