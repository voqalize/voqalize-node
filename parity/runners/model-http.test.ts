/**
 * Layer 5 with the real packages, `openai` and `@google/genai`, against a model on this machine
 * (`scripted/model-server.ts`). Two questions:
 *
 * 1. Do the scripted clients behave as the packages do? Each story below runs on both.
 * 2. Is what leaves the process what the brain meant, and what Python's packages send?
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import type { GoogleGenAI } from '@google/genai'
import type { OpenAI } from 'openai'
import { BENCH } from './bench.ts'
import { readScripts, turnsOverHttp, type Script } from './contract.ts'
import { miniSdk } from './fake/mini-brain.ts'
import { parseJson, type Json } from './lossless.ts'
import { Gates } from './scripted/brain.ts'
import { ModelServer, type SeenRequest } from './scripted/model-server.ts'
import { geminiRequest, ScriptedGemini, ScriptedOpenAI, withoutEmpty, type Engine } from './scripted/models.ts'
import { loadBrainSdk, type BrainSdk } from './scripted/sdk.ts'

const ENGINES = ['gemini', 'openai'] as const
const open: AsyncDisposable[] = []
afterEach(async () => {
  for (const one of open.splice(0)) await one[Symbol.asyncDispose]()
})

async function start(engine: Engine, hops: readonly Json[], gates: Gates): Promise<ModelServer> {
  const server = await ModelServer.start(engine, hops, gates)
  open.push(server)
  return server
}

// ─── The scripted clients against the packages ───────────────────────────────

/** The words of a stream's step, or its type. */
type Read = (signal?: AbortSignal) => Promise<AsyncIterable<unknown>>

const reader = (engine: Engine, client: object): Read =>
  engine === 'gemini'
    ? async (abortSignal) =>
        (client as GoogleGenAI).models.generateContentStream({ model: 'm', contents: 'hi', config: { ...(abortSignal && { abortSignal }) } })
    : async (signal) =>
        (await (client as OpenAI).responses.create({ model: 'm', input: 'hi', stream: true }, { ...(signal && { signal }) })) as AsyncIterable<unknown>

interface Chunk { candidates?: { content?: { parts?: object[] }; finishReason?: string }[]; usageMetadata?: object; type?: string; delta?: string }
/** What a brain reads of a step. */
function seen(chunk: unknown): unknown {
  const { candidates, usageMetadata, type, delta } = chunk as Chunk
  if (type !== undefined) return delta === undefined ? type : `${type}: ${delta}`
  return { parts: candidates?.[0]?.content?.parts, finish: candidates?.[0]?.finishReason, tokens: (usageMetadata as { promptTokenCount?: number } | undefined)?.promptTokenCount }
}
/** Which error a brain can tell from another. */
const kind = (error: unknown): string => {
  const { name, message, code, constructor } = error as Error & { code?: unknown }
  return name === 'AbortError' ? 'AbortError' : `${constructor.name} ${typeof code === 'string' ? `${code} ${message}` : ''}`
}

/** Reads until `each` says stop, and tells everything a brain could notice. */
async function story(read: Read, signal?: AbortSignal, each: (n: number) => boolean = () => true): Promise<unknown[]> {
  const out: unknown[] = []
  try {
    const stream = await read(signal)
    for await (const chunk of stream) {
      out.push(seen(chunk))
      if (!each(out.length)) return [...out, 'left']
    }
    out.push('over')
  } catch (error) {
    out.push(kind(error))
  }
  return out
}

const HOP: Json = parseJson(`{"items": [{"thought": "t"}, {"say": ["One ", "two"]}, {"call": "show", "args": {"name": "meals"}}],
  "usage": {"input": 7, "output": 3, "reasoning": 1, "cached_input": 2}}`)
const WAITS: Json = parseJson('[{"say": ["One "]}, {"wait": "model"}, {"say": ["two"]}]')

describe.each(ENGINES)('the scripted client of %s does what the real one does', (engine) => {
  const both = async (hops: Json[], run: (read: Read, gates: Gates) => Promise<unknown>): Promise<unknown> => {
    const [fakeGates, realGates] = [new Gates(), new Gates()]
    const scripted = engine === 'gemini' ? new ScriptedGemini(hops, fakeGates) : new ScriptedOpenAI(hops, fakeGates)
    const fake = await run(reader(engine, scripted.client), fakeGates)
    const server = await start(engine, hops, realGates)
    const real = await run(reader(engine, server.client()), realGates)
    expect(fake).toEqual(real)
    return real
  }

  test('a whole answer', async () => {
    const got = await both([HOP], (read) => story(read))
    expect(got).toContain('over')
    expect(got).toHaveLength(engine === 'gemini' ? 6 : 7)
  })

  test('an abort while it waits for more', async () => {
    const got = await both([WAITS], async (read, gates) => {
      const stop = new AbortController()
      const told = await story(read, stop.signal, (n) => {
        if (n === (engine === 'gemini' ? 1 : 2)) queueMicrotask(() => stop.abort())
        return true
      })
      gates.open('model')
      return told
    })
    // OpenAI's package ends the stream as if the answer were over.
    expect((got as unknown[]).at(-1)).toBe(engine === 'gemini' ? 'AbortError' : 'over')
  })

  test('an abort before the request', async () => {
    const got = await both([HOP], (read) => story(read, AbortSignal.abort()))
    expect(got).toEqual([engine === 'gemini' ? 'AbortError' : 'APIUserAbortError '])
  })

  test('a stream that was left is over, and a brain may read no more of it', async () => {
    await both([HOP], (read) => story(read, undefined, (n) => n < 2))
  })

  test('an answer without an end, and more requests than answers', async () => {
    const got = await both([parseJson('{"items": [{"say": ["One"]}], "finish": "none"}')], async (read) => [await story(read), await story(read)])
    expect((got as unknown[][]).map((one) => one.at(-1))).toEqual(['over', 'over'])
  })

  if (engine === 'openai') {
    test.each(['failed', 'error', 'incomplete'])('an answer that ends as %s', async (finish) => {
      const got = await both([parseJson(`{"items": [], "finish": "${finish}"}`)], (read) => story(read))
      const last = (got as string[]).at(-1)
      expect(last).toBe(finish === 'error' ? 'APIError rate_limit_exceeded Slow down — please' : 'over')
    })
  }
})

test("who stops the model when a stream is left: OpenAI's package does, Google's does not", async () => {
  for (const engine of ENGINES) {
    const gates = new Gates()
    const server = await start(engine, [WAITS], gates)
    expect((await story(reader(engine, server.client()), undefined, () => false)).at(-1)).toBe('left')
    const [request] = server.requests as [SeenRequest]
    if (engine === 'gemini') gates.open('model') // it still writes to nobody
    expect(await request.leftEarly).toBe(engine === 'openai')
  }
  const gates = new Gates()
  const server = await start('gemini', [WAITS], gates)
  const stop = new AbortController()
  await story(reader('gemini', server.client()), stop.signal, () => false)
  stop.abort()
  expect(await server.requests[0]!.leftEarly).toBe(true)
})

test('a connection that breaks is an error in both packages, and is not asked for again', async () => {
  for (const engine of ENGINES) {
    const server = await start(engine, [parseJson('[{"say": ["One "]}, {"raise": "gone"}]')], new Gates())
    const got = await story(reader(engine, server.client()))
    expect(got.at(-1)).not.toBe('over')
    expect(server.requests).toHaveLength(1)
  }
})

// ─── What leaves the process ──────────────────────────────────────────────────

interface PythonRequest { method: string; path: string; body: Record<string, unknown> }
const python = JSON.parse(
  // Python's package writes NaN and Infinity, which are no JSON and which the API refuses. JavaScript's writes null.
  readFileSync(join(BENCH, 'generated/http/bodies.json'), 'utf8').replaceAll(/: -?(NaN|Infinity)\b/g, ': null').replaceAll(/^(\s*)-?(NaN|Infinity)(,?)$/gm, '$1null$3'),
) as { runs: { name: string; engine: Engine; requests: PythonRequest[] }[] }
const scripts = new Map(readScripts(join(BENCH, 'contract')).map((s) => [s.name, s]))

const DATA = new Set(['args', 'response', 'parametersJsonSchema', 'responseJsonSchema', 'parameters'])
/** Google's API reads `thinking_level` as `thinkingLevel`, and its Python package writes some names so. */
function camelKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(camelKeys)
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(Object.entries(value).map(([key, v]) => {
    const name = key.replaceAll(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())
    return [name, DATA.has(name) ? v : camelKeys(v)]
  }))
}
/** What a body of either package says, in one form. */
const meaning = (engine: Engine, body: Record<string, unknown>): unknown => {
  if (engine === 'openai') return body
  const { systemInstruction, ...rest } = withoutEmpty(camelKeys(body)) as Record<string, unknown>
  const { parts } = (systemInstruction ?? {}) as { parts?: unknown }
  return { ...rest, systemInstruction: parts }
}
/** The version in the path is the client's, which is the customer's. */
const endpoint = ({ method, path }: { method: string; path: string }): string => `${method} ${path.replace(/^\/v1(beta)?\//, '/')}`

/** Every request of a script, as the real package sent it, against what the brain gave it. */
async function sent(sdk: BrainSdk, script: Script, engine: Engine): Promise<SeenRequest[]> {
  const server = await start(engine, script.hops, new Gates())
  const client = server.client()
  const asked: unknown[] = []
  if (engine === 'gemini') {
    const { models } = client as GoogleGenAI
    const real = models.generateContentStream
    models.generateContentStream = (params) => (asked.push(geminiRequest(params)), real(params))
  } else {
    const { responses } = client as OpenAI
    const real = responses.create.bind(responses) as (...args: unknown[]) => unknown
    responses.create = ((body: object, options: object) => (asked.push(JSON.parse(JSON.stringify(body))), real(body, options))) as typeof responses.create
  }
  await turnsOverHttp(sdk, script, engine, client)
  expect(server.requests.map(({ body }) => asBrainMeant(engine, body))).toEqual(asked.map((r) => withoutModel(engine, r)))
  return server.requests
}

/** A Gemini body in the form of `geminiRequest`, without the model, which is in the path. */
function asBrainMeant(engine: Engine, body: Record<string, unknown>): unknown {
  if (engine === 'openai') return body
  const { contents, systemInstruction, tools = [], toolConfig, generationConfig = {} } = withoutEmpty(body) as Record<string, never>
  const { parts = [] } = (systemInstruction ?? {}) as { parts?: { text: string }[] }
  const declared = (tools as { functionDeclarations: object[] }[]).flatMap((t) => t.functionDeclarations)
  const config = { systemInstruction: parts.map((p) => p.text).join(''), tools: declared, toolConfig, ...(generationConfig as object) }
  return withoutEmpty({ contents, config: JSON.parse(JSON.stringify(config)) as object })
}
const withoutModel = (engine: Engine, asked: unknown): unknown => {
  if (engine === 'openai') return asked
  const { model: _, ...rest } = asked as { model: string }
  return rest
}

/** Why the SDK's own brain for an engine cannot be made, while it is a stub. */
const missing = await loadBrainSdk().then(({ GeminiBrain, OpenAIBrain }) => {
  const why = (make: () => object): string | null => {
    try {
      make()
      return null
    } catch (error) {
      return (error as Error).message
    }
  }
  const client = { models: { generateContentStream: () => {} } }
  return {
    gemini: why(() => new GeminiBrain({ client: client as never, systemInstruction: '' })),
    openai: why(() => new OpenAIBrain({ client: { responses: { create: () => {} } } as never, model: 'm', systemInstruction: '' })),
  }
})

/**
 * What the overlay accepts for a script, or undefined: the brain's requests, as `pins/contract` holds them. The judge
 * says whether the difference is right; here the real package must send exactly that.
 */
function pinned(name: string, engine: Engine): unknown[] | undefined {
  const file = join(BENCH, 'pins/contract', `${name}.${engine}.json`)
  if (!existsSync(file)) return undefined
  const { steps } = JSON.parse(readFileSync(file, 'utf8')) as { steps: { requests?: unknown[] }[] }
  return steps.flatMap(({ requests = [] }) => requests)
}

/** What the small brain can answer as Python does. */
const SMALL = new Set(['a_plain_turn_is_one_unit', 'a_tool_gets_the_arguments_the_model_sent', 'a_tool_reaches_the_session',
  'a_tool_result_of_null', 'every_request_extends_the_last'])

describe('what leaves the process', () => {
  test('there is something to compare', () => {
    expect(python.runs.length).toBeGreaterThan(30)
    expect(python.runs.filter((r) => SMALL.has(r.name))).toHaveLength(2 * SMALL.size)
    for (const { name } of python.runs) {
      for (const step of scripts.get(name)!.steps) expect(['user', 'finalize']).toContain(step.entries[0]![0])
    }
  })

  const check = async (sdk: BrainSdk, { name, engine, requests }: (typeof python.runs)[number]): Promise<void> => {
    const got = await sent(sdk, scripts.get(name)!, engine)
    expect(got.map(endpoint)).toEqual(requests.map(endpoint))
    const accepted = pinned(name, engine)
    if (accepted !== undefined) expect(got.map((r) => asBrainMeant(engine, r.body))).toEqual(accepted.map((r) => withoutModel(engine, r)))
    else expect(got.map((r) => meaning(engine, r.body))).toEqual(requests.map((r) => meaning(engine, r.body)))
  }

  test.each(python.runs.filter((r) => SMALL.has(r.name)))('the small brain: $name [$engine]', async (run) => check(await miniSdk(), run))

  // The brains that are written. The others are stubs, and their runs start by themselves when they are not.
  const written = python.runs.filter(({ engine }) => missing[engine] === null)
  test.each(written)('$name [$engine]', async (run) => check(await loadBrainSdk(), run))

  test('a brain that is not there is a stub, and the overlay says so', () => {
    const stubs = Object.values(missing).filter((why) => why !== null)
    for (const why of stubs) expect(why).toMatch(/is not implemented yet: it comes in phase 2$/)
    if (stubs.length > 0) expect(readFileSync(join(BENCH, 'differs.yaml'), 'utf8')).toMatch(/^ {2}contract: \{pending: 2,/m)
  })
})
