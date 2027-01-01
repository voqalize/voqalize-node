/**
 * What `OpenAIBrain` sends and reads, against Python's (`parity/python/openai_requests.py`, which has the twin of the
 * brain): the bodies that the real `openai` package sends to a server on this machine, and each event of the API.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { BENCH } from '../../parity/runners/bench.ts'
import { ToolChoice, type OpenAIBrainOptions, type Tool } from '../../src/openai/index.ts'
import { SpokenResponse } from '../../src/openai/response.ts'
import { chunksOf } from '../../src/openai/stream.ts'
import { captureLogs } from '../support/session.ts'
import { ApiServer, ask, Guide, heard, type ApiEvent } from '../support/openai-model.ts'
import { drain, quietSession } from '../support/voice-model.ts'

interface PythonOptions { brain?: 'Bare'; options?: Record<string, unknown>; reasoning?: string; max_tool_hops?: number }
interface Run {
  name: string
  options: PythonOptions
  steps: { user?: string; respond_with?: string; finalize?: string; system?: string }[]
  script: ApiEvent[][]
  bodies: Record<string, unknown>[]
  errors: (string | null)[]
}
interface Usage { input: number; cached_input: number; cache_write: number; output: number; reasoning: number }
interface Read { event: ApiEvent; error?: string; chunks?: { parts: object[]; finished: boolean; usage: Usage | null }[] }
const python = JSON.parse(readFileSync(join(BENCH, 'generated/openai_requests.json'), 'utf8')) as { runs: Run[]; events: Read[] }

class Bare extends Guide {
  override get tools(): readonly Tool[] { return [] }
}

const servers: ApiServer[] = []
let logs: ReturnType<typeof captureLogs>
beforeEach(() => { logs = captureLogs() })
afterEach(() => {
  logs.stop()
  for (const server of servers.splice(0)) server.close()
})

/** D4: the text of the API, which Python raises and logs at ERROR, is at DEBUG. Only the code goes on. */
const TOLD: Record<string, string> = {
  failed: 'the response of OpenAI failed: server_error. What it said is logged at DEBUG',
  error_event: 'the stream of OpenAI failed: rate_limit_exceeded. What it said is logged at DEBUG',
}

/** zod and pydantic write one meaning in two ways. The bench's layer 6 compares that. */
const withoutSchemas = (body: Record<string, unknown>): Record<string, unknown> =>
  !Array.isArray(body['tools']) ? body : {
    ...body,
    tools: body['tools'].map((each: Record<string, unknown>) =>
      typeof each['parameters'] !== 'object' ? each : { ...each, parameters: Object.keys((each['parameters'] as { properties: object }).properties) }),
  }

test.each(python.runs)('the requests of $name', async ({ name, options, steps, script, bodies, errors }) => {
  const server = new ApiServer(script)
  servers.push(server)
  const { brain: kind, options: more, reasoning, max_tool_hops: maxToolHops } = options
  const given: Partial<OpenAIBrainOptions> = { options: more, reasoning, maxToolHops }
  const brain = new (kind === 'Bare' ? Bare : Guide)(await server.client(), given)
  const got: (string | null)[] = []
  for (const { user, respond_with: choice, finalize, system } of steps) {
    try {
      if (user !== undefined) await ask(brain, user)
      else if (choice !== undefined) {
        await drain(brain.respondWith(quietSession, { tools: choice === 'none' ? ToolChoice.NONE : ToolChoice.only(choice) }))
      } else if (finalize !== undefined) heard(brain, finalize)
      else brain.systemInstruction = system!
      got.push(null)
    } catch (error) {
      got.push((error as Error).message)
    }
  }
  expect(server.asked.map(({ path }) => path)).toEqual(bodies.map(() => '/v1/responses'))
  expect(server.asked.map(({ body }) => withoutSchemas(body))).toEqual(bodies.map(withoutSchemas))
  expect(got).toEqual(errors.map((error) => error === null ? null : TOLD[name]))
  const texts = logs.lines.filter(({ level, message }) => level === 'DEBUG' && message.startsWith('openai: the request failed: '))
  expect(texts.map(({ message }) => message.split('failed: ').slice(1).join('failed: ').split('\n')[0])).toEqual(errors.filter((error) => error !== null).map((error) => expect.stringContaining(error) as string))
})

test.each(python.events)('the event $event', ({ event, error, chunks }) => {
  const read = () => chunksOf(event, new SpokenResponse())
  if (error !== undefined) return void expect(read).toThrow(expect.objectContaining({ message: error }) as Error)
  // As JSON, which tells null from what is not there.
  expect(read().map(({ parts, finished, usage }) => ({ parts: parts.map(({ kind, raw, text }) => ({ kind, raw, text })), finished, usage })))
    .toStrictEqual(chunks!.map(({ usage, ...rest }) => ({
      ...rest,
      usage: usage === null ? null : expect.objectContaining({
        input: usage.input, cachedInput: usage.cached_input, cacheWrite: usage.cache_write, output: usage.output, reasoning: usage.reasoning,
      }) as object,
    })))
})
