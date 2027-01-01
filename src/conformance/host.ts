import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocketServer } from 'ws'
import { runCall } from '../hosting/attach.ts'
import type { AttachOptions, BrainFactory } from '../hosting/options.ts'
import { checkRules } from '../hosting/run-session.ts'
import type { Clock } from '../internal/clock.ts'
import { handled, refusePromises } from '../internal/promises.ts'
import { systemClock } from '../internal/system-clock.ts'
import { CLOSE_TIMEOUT_MS, MAX_MESSAGE_BYTES } from '../wire/transport.ts'

/** The options of `BrainServer` and `brainServer`. */
export type BrainServerOptions = {
  /** `'127.0.0.1'` by default. */
  readonly host?: string | undefined
  /** Any free port by default. */
  readonly port?: number | undefined
} & (
  | {
      /** The keys to check the token with, as PEM text: `generateKeypair().publicPem`. */
      readonly publicKeys: string | readonly string[]
      /** The id of the agent that the brain serves, or several. */
      readonly expectAgent: string | readonly string[]
      readonly allowUnverified?: false | undefined
    }
  | {
      /** Accepts connections without checking their token. */
      readonly allowUnverified: true
      readonly publicKeys?: string | readonly string[] | undefined
      readonly expectAgent?: string | readonly string[] | undefined
    }
)

/** The server is going away. As Python's closes its connections. */
const CLOSE_GOING_AWAY = 1001

/** Serves a brain on your own machine, for a test. */
export class BrainServer {
  readonly #call: AttachOptions
  readonly #host: string
  readonly #port: number
  readonly #clock: Clock = systemClock
  readonly #calls = new Set<Promise<void>>()
  #server: { readonly http: Server; readonly sockets: WebSocketServer } | null = null
  #bound: number | null = null

  constructor(brain: BrainFactory, options: BrainServerOptions) {
    refusePromises(options, 'BrainServer')
    if (typeof brain !== 'function') throw new TypeError('BrainServer: the brain must be a function that returns a new Brain')
    const { host = '127.0.0.1', port = 0, ...rules } = options
    const keys = [rules.publicKeys ?? []].flat()
    // `attach` would take Voqalize's own keys here. No token of a test is signed with those.
    if (rules.allowUnverified !== true && !keys.some((key) => key?.trim())) {
      throw new RangeError('BrainServer: pass publicKeys (see generateKeypair) or allowUnverified: true')
    }
    checkRules(rules)
    this.#call = { ...rules, brain, path: '/' }
    this.#host = host
    this.#port = port
  }

  /** The port it listens on. Throws before `start`. */
  get port(): number {
    if (this.#bound === null) throw new Error('BrainServer: not started')
    return this.#bound
  }

  /** The URL to give to `ScenarioContext` and `runSuite`. Throws before `start`. */
  get url(): string {
    return `ws://${this.#host.includes(':') ? `[${this.#host}]` : this.#host}:${this.port}`
  }

  /** Begins to listen. Returns the port. */
  start(): Promise<number> {
    return handled(this.#start())
  }

  /** Stops, and closes every connection. */
  close(): Promise<void> {
    return handled(this.#close())
  }

  /** The same as `close`, for `await using`. */
  [Symbol.asyncDispose](): Promise<void> {
    return this.close()
  }

  async #start(): Promise<number> {
    if (this.#server !== null) throw new Error('BrainServer: started already')
    // Not the one that `ws` would make: `close` has to end its connections.
    const http = createServer((_request, response) => void response.writeHead(426, { connection: 'close' }).end('Upgrade Required'))
    const server = new WebSocketServer({
      server: http,
      perMessageDeflate: false,
      maxPayload: MAX_MESSAGE_BYTES,
      // For a peer that begins to close and never ends. The types of `ws` do not know it yet.
      ...{ closeTimeout: CLOSE_TIMEOUT_MS },
    })
    this.#server = { http, sockets: server }
    server.on('connection', (ws, request) => {
      const query = request.url?.split(/\?(.*)/s, 2)[1] ?? ''
      const call = runCall(ws, request, query, this.#call, this.#clock)
      this.#calls.add(call)
      void call.finally(() => this.#calls.delete(call))
    })
    try {
      // The listener for errors stays: an 'error' that nobody listens to ends the process.
      await new Promise<void>((resolve, reject) => {
        server.once('listening', resolve).on('error', reject)
        http.listen(this.#port, this.#host)
      })
    } catch (error) {
      this.#server = null
      throw error
    }
    this.#bound = (http.address() as AddressInfo).port
    return this.#bound
  }

  async #close(): Promise<void> {
    const server = this.#server
    if (server === null) return
    this.#server = null
    const { http, sockets } = server
    sockets.close()
    const closed = new Promise((resolve) => http.close(resolve))
    // Those that asked for nothing yet, or for only half of it: they would hold it open. Calls are not among them.
    http.closeAllConnections()
    for (const ws of sockets.clients) ws.close(CLOSE_GOING_AWAY)
    await Promise.all([closed, ...this.#calls])
  }
}

/** Starts a `BrainServer`: `await using server = await brainServer(() => new MyBrain(), options)`. */
export function brainServer(brain: BrainFactory, options: BrainServerOptions): Promise<BrainServer> {
  return handled(started(brain, options))
}

async function started(brain: BrainFactory, options: BrainServerOptions): Promise<BrainServer> {
  const server = new BrainServer(brain, options)
  await server.start()
  return server
}
