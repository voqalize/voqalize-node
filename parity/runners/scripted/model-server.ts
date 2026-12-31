/**
 * A model on this machine: an HTTP server that answers Gemini's and OpenAI's streaming requests from
 * the hops of a layer 5 script, so that tests can use the real packages. It keeps every request, and
 * what became of its connection. Nothing leaves the machine, and it takes any key.
 */
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { GoogleGenAI } from '@google/genai'
import { OpenAI } from 'openai'
import type { Json } from '../lossless.ts'
import type { Gates } from './brain.ts'
import { geminiEvents, hopOf, openaiEvents, withoutCalls, type Engine } from './models.ts'

export interface SeenRequest {
  readonly method: string
  readonly path: string
  readonly body: Record<string, unknown>
  /** True when the client went away before the answer was over. Settles when the connection does. */
  readonly leftEarly: Promise<boolean>
}

export class ModelServer implements AsyncDisposable {
  readonly requests: SeenRequest[] = []
  readonly #engine: Engine
  readonly #hops: Json[]
  readonly #gates: Gates
  readonly #server = createServer((request, response) => void this.#answer(request, response))

  private constructor(engine: Engine, hops: readonly Json[], gates: Gates) {
    this.#engine = engine
    this.#hops = [...hops]
    this.#gates = gates
  }

  static async start(engine: Engine, hops: readonly Json[], gates: Gates): Promise<ModelServer> {
    const server = new ModelServer(engine, hops, gates)
    server.#server.listen(0, '127.0.0.1')
    await once(server.#server, 'listening')
    return server
  }

  /** The real client of the engine's package, set to this server. */
  client(): GoogleGenAI | OpenAI {
    const url = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`
    return this.#engine === 'gemini'
      ? new GoogleGenAI({ apiKey: 'test-key', vertexai: false, httpOptions: { baseUrl: url } })
      : new OpenAI({ apiKey: 'test-key', baseURL: `${url}/v1`, maxRetries: 0, organization: null, project: null })
  }

  async [Symbol.asyncDispose](): Promise<void> {
    this.#server.closeAllConnections()
    this.#server.close()
    await once(this.#server, 'close')
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>
    const leftEarly = once(response, 'close').then(() => !response.writableEnded)
    this.requests.push({ method: request.method ?? '', path: request.url ?? '', body, leftEarly })

    const choice = body['toolConfig'] as { functionCallingConfig?: { mode?: string } } | undefined
    const mayCall = choice?.functionCallingConfig?.mode !== 'NONE' && body['tool_choice'] !== 'none'
    const next = hopOf(this.#hops.shift() ?? [])
    const hop = mayCall ? next : withoutCalls(next)
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.flushHeaders()
    for (const step of this.#engine === 'gemini' ? geminiEvents(hop) : openaiEvents(hop)) {
      if ('wait' in step) await this.#gates.wait(step.wait)
      else if ('raise' in step) return void response.destroy()
      else {
        // OpenAI names each event; its package tells an error by that name.
        const name = this.#engine === 'openai' ? `event: ${String((step.event as { type?: unknown }).type)}\n` : ''
        response.write(`${name}data: ${JSON.stringify(step.event)}\n\n`)
      }
    }
    response.end()
  }
}
