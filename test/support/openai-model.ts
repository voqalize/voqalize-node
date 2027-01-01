/**
 * OpenAI's API on this machine, for the real `openai` package: each request gets the next answer, a list of events
 * as the API writes them. Beside it the brain of `test_openai_brain.py`.
 */
import { once } from 'node:events'
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import OpenAI, { type ClientOptions } from 'openai'
import { z } from 'zod'
import { Finalize } from '../../src/index.ts'
import { OpenAIBrain, tool, type OpenAIBrainOptions, type Tool } from '../../src/openai/index.ts'
import { historyOf } from '../../src/voice/internals.ts'
import type { OpenAITurn } from '../../src/openai/turn.ts'
import { ask as askBrain, quietSession } from './voice-model.ts'

export type ApiEvent = Readonly<Record<string, unknown>>
/** An event, a wait, or bytes as they are. `'break'` cuts the connection. */
export type AnswerStep = ApiEvent | Promise<unknown> | string
/** The steps of a stream, an answer that is none, or no answer at all. */
export type Answer = readonly AnswerStep[] | { readonly wait: true } | { readonly status: number; readonly headers?: Record<string, string>; readonly body?: unknown }

export const say = (...pieces: string[]): ApiEvent[] => pieces.map((delta) => ({ type: 'response.output_text.delta', delta }))
/** One message of a response as the API sends it, under its phase. Null is a message that says none. */
export const phased = (output_index: number, phase: string | null, ...pieces: string[]): ApiEvent[] => {
  const item = { type: 'message', id: `msg_${output_index}`, role: 'assistant', content: [], ...(phase === null ? {} : { phase }) }
  return [
    { type: 'response.output_item.added', output_index, item: { ...item, status: 'in_progress' } },
    ...say(...pieces).map((event) => ({ ...event, output_index })),
    { type: 'response.output_item.done', output_index, item: { ...item, status: 'completed' } },
  ]
}
export const itemDone = (item: object): ApiEvent => ({ type: 'response.output_item.done', item })
export const call = (name: string, args = '{}', call_id = 'c1'): ApiEvent =>
  itemDone({ type: 'function_call', id: 'fc_1', call_id, name, arguments: args, status: 'completed' })
export const thought = (id = 'rs_1'): ApiEvent =>
  itemDone({ type: 'reasoning', id, summary: [], encrypted_content: 'opaque', status: 'completed' })
export const done = (usage: object | null = null): ApiEvent => ({ type: 'response.completed', response: { usage } })

export interface Asked {
  readonly path: string
  readonly headers: IncomingHttpHeaders
  readonly body: Record<string, unknown> & { readonly input: Record<string, unknown>[] }
  /** Settles with the connection: whether the client left before the answer was over. */
  readonly leftEarly: Promise<boolean>
}

export class ApiServer {
  readonly asked: Asked[] = []
  readonly #answers: Answer[]
  readonly #server = createServer((request, response) => void this.#answer(request, response))
  readonly #waiting: (() => void)[] = []

  constructor(answers: readonly Answer[]) {
    this.#answers = [...answers]
  }

  async client(options: ClientOptions = {}): Promise<OpenAI> {
    this.#server.listen(0, '127.0.0.1')
    await once(this.#server, 'listening')
    const { port } = this.#server.address() as AddressInfo
    return new OpenAI({ apiKey: 'test-key', baseURL: `http://127.0.0.1:${port}/v1`, organization: null, project: null, ...options })
  }

  /** Settles when a request with this number has come, from 1. */
  async request(number: number): Promise<Asked> {
    while (this.asked.length < number) await new Promise<void>((resolve) => void this.#waiting.push(resolve))
    return this.asked[number - 1]!
  }

  close(): void {
    this.#server.closeAllConnections()
    this.#server.close()
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const leftEarly = once(response, 'close').then(() => !response.writableEnded)
    this.asked.push({ path: request.url ?? '', headers: request.headers, body: JSON.parse(Buffer.concat(chunks).toString()) as Asked['body'], leftEarly })
    for (const tell of this.#waiting.splice(0)) tell()
    const answer = this.#answers.shift() ?? []
    if ('wait' in answer) return
    if ('status' in answer) {
      response.writeHead(answer.status, { 'content-type': 'application/json', ...answer.headers })
      return void response.end(JSON.stringify(answer.body ?? {}))
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.flushHeaders()
    for (const step of answer) {
      if (step === 'break') return void response.destroy()
      if (typeof step === 'string') response.write(step)
      else if (step instanceof Promise) await step
      else response.write(`event: ${String(step['type'])}\ndata: ${JSON.stringify(step)}\n\n`)
    }
    response.end()
  }
}

const Section = z.object({ section: z.enum(['pricing', 'security']) }).meta({ description: 'Which section to open.' })

export class Guide extends OpenAIBrain {
  readonly ran: string[] = []

  constructor(client: OpenAI, options: Partial<OpenAIBrainOptions> = {}) {
    super({ client, systemInstruction: 'be brief', model: 'a-model', ...options })
  }

  override get tools(): readonly Tool[] {
    return [this.openSection, this.where, this.label]
  }

  openSection = tool({
    name: 'open_section', description: 'Open a section.', input: Section,
    run: ({ section }) => (this.ran.push(`open:${section}`), 'ok'),
  })
  where = tool({
    name: 'where', description: 'Where they are.', needsResultNow: true,
    run: () => (this.ran.push('where'), 'on pricing'),
  })
  label = tool({ name: 'label', description: 'A label to read.', run: () => 'Café <b> & "q" \u2028 ☕ \\u2028' })
}

export const turnsOf = (brain: object): readonly OpenAITurn[] => historyOf(brain) as readonly OpenAITurn[]
/** The caller heard this of the next piece of speech. */
export const heard = (brain: OpenAIBrain, text: string, generated = text): void =>
  void brain.onFinalize(quietSession, new Finalize({ speechId: 1, heard: text, generated }))
/** Reads a whole answer, outside of any turn. */
export const ask = (brain: OpenAIBrain, words = 'hello', session = quietSession): Promise<string[]> => askBrain(brain as never, words, session)
