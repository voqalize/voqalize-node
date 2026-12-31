import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import { SessionRejected } from '../errors.ts'
import type { Clock } from '../internal/clock.ts'
import { keepAlive } from '../internal/keep-alive.ts'
import { idForLog } from '../internal/log-text.ts'
import { log } from '../internal/logger.ts'
import { refusePromises } from '../internal/promises.ts'
import { isA } from '../internal/safe-text.ts'
import { systemClock } from '../internal/system-clock.ts'
import { CLOSE_TIMEOUT_MS, MAX_MESSAGE_BYTES } from '../wire/transport.ts'
import type { AttachOptions } from './options.ts'
import { checkRules, runSessionWith } from './run-session.ts'

const CLOSE_NORMAL = 1000
/** The connection does not say which session it is for. */
const CLOSE_POLICY = 1008
/** The token is not good. Voqalize does not try again. */
const CLOSE_REJECTED = 4000

/**
 * Runs your brain on your own HTTP server: `node:http`, or the server under Express, Fastify or
 * Hono. It answers WebSocket connections on `path` and leaves every plain request to your app, also
 * one that asks for another protocol, such as `Upgrade: h2c`. A WebSocket on another path goes to your
 * own `upgrade` listener, or gets 404 when you have none.
 *
 * ```ts
 * attach(app.listen(8080), { path: '/brain', brain: () => new Concierge(), expectAgent })
 * ```
 *
 * It checks the token of every connection, and pings it every 20 seconds: a caller that does not answer
 * within 20 more is gone, and its call ends. Nothing to wait for: calls run until they end.
 */
export function attach(
  server: {
    on(event: 'upgrade', listener: (request: IncomingMessage, socket: Duplex, head: Buffer) => void): unknown
  },
  options: AttachOptions,
): void {
  attachWith(server, options, { clock: systemClock })
}

/** `attach` with a clock, for the tests. @internal */
export function attachWith(
  server: {
    on(event: 'upgrade', listener: (request: IncomingMessage, socket: Duplex, head: Buffer) => void): unknown
  },
  options: AttachOptions,
  { clock }: { readonly clock: Clock },
): void {
  refusePromises(options, 'attach')
  const { path, signal } = options
  // Now, and not at the first call: a mistake here refuses every one.
  checkRules(options)
  if (typeof options.brain !== 'function') throw new TypeError('the brain option must be a function that returns a new Brain')
  if (typeof path !== 'string' || !path.startsWith('/') || /[?#]/.test(path)) {
    throw new RangeError(`path must be a path such as '/brain', without a query; it was ${JSON.stringify(path)}`)
  }
  if (signal?.aborted) return

  const upgrades = new WebSocketServer({
    noServer: true,
    clientTracking: false,
    perMessageDeflate: false,
    maxPayload: MAX_MESSAGE_BYTES,
    // For a peer that begins to close and never ends. The types of `ws` do not know it yet.
    ...{ closeTimeout: CLOSE_TIMEOUT_MS },
  })
  const routes = routesOf(server)
  routes.add(path, (request, socket, head, query) => {
    upgrades.handleUpgrade(request, socket, head, (ws) => void runCall(ws, request, query, options, clock))
  })
  signal?.addEventListener('abort', () => routes.remove(path), { once: true })
}

/**
 * One call, from the open socket until it begins to close: the session is over then, `onSessionEnd` too. Never
 * rejects. The conformance kit's `BrainServer` answers its calls with it as well. @internal
 */
export async function runCall(
  ws: WebSocket, request: IncomingMessage, query: string, options: AttachOptions, clock: Clock,
): Promise<void> {
  // For the socket's whole life: an 'error' that nobody listens to ends the process. The session logs it.
  ws.on('error', () => {})
  keepAlive(ws, clock)
  const sessionId = new URLSearchParams(query).get('session_id')
  if (!sessionId) return hangUp(ws, CLOSE_POLICY, 'expected ?session_id=', clock)
  const { signal: stop, path: _, ...rest } = options
  await runSessionWith(ws, { ...rest, sessionId, token: request.headers.authorization }, { clock, stop }).then(
    () => hangUp(ws, CLOSE_NORMAL, '', clock),
    (error: unknown) => {
      if (isA(error, SessionRejected)) {
        log.warning(`attach: refused: ${error.message}`)
        return hangUp(ws, CLOSE_REJECTED, 'unauthorized', clock)
      }
      log.error(`attach: session ${idForLog(sessionId)} failed`, error)
      hangUp(ws, CLOSE_NORMAL, '', clock)
    },
  )
}

/** Closes a socket, and drops it when the other side does not answer. */
function hangUp(ws: WebSocket, code: number, reason: string, clock: Clock): void {
  if (ws.readyState === ws.CLOSED) return
  const limit = clock.setTimer(() => ws.terminate(), CLOSE_TIMEOUT_MS)
  ws.once('close', () => limit.cancel())
  ws.close(code, reason)
}

// ─── Paths ───────────────────────────────────────────────────────────────────

type OnUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => void
type Accept = (...args: [...Parameters<OnUpgrade>, query: string]) => void
interface Server {
  on(event: 'upgrade', listener: OnUpgrade): unknown
  off?(event: 'upgrade', listener: OnUpgrade): unknown
  listenerCount?(event: 'upgrade'): number
  /** Whether Node treats a request with an `Upgrade` header as one. By default: if anyone listens. */
  shouldUpgradeCallback?: ((request: IncomingMessage) => boolean) | undefined
}

/** The paths of each server that `attach` answers, on one listener for all of them. */
const attached = new WeakMap<object, Routes>()

function routesOf(server: Server): Routes {
  let routes = attached.get(server)
  if (routes === undefined) attached.set(server, (routes = new Routes(server)))
  return routes
}

class Routes {
  readonly #server: Server
  readonly #paths = new Map<string, Accept>()
  /** What the server decided by before us: Node's own rule, or the app's. */
  #appDecides: Server['shouldUpgradeCallback']

  constructor(server: Server) {
    this.#server = server
  }

  #listen(): void {
    this.#server.on('upgrade', this.#onUpgrade)
    this.#appDecides = this.#server.shouldUpgradeCallback
    if (this.#appDecides !== undefined) this.#server.shouldUpgradeCallback = this.#shouldUpgrade
  }

  #stopListening(): void {
    this.#server.off?.('upgrade', this.#onUpgrade)
    // If the app has set its own since then, that one stays.
    if (this.#server.shouldUpgradeCallback === this.#shouldUpgrade) this.#server.shouldUpgradeCallback = this.#appDecides
  }

  /**
   * Any client may ask for another protocol: `curl --http2` does, with `Upgrade: h2c`. Once someone
   * listens for upgrades, Node no longer gives such a request to the app. So we ask for WebSockets only.
   */
  readonly #shouldUpgrade = (request: IncomingMessage): boolean => {
    if (this.#appDecides?.call(this.#server, request) === false) return false
    const others = (this.#server.listenerCount?.('upgrade') ?? 1) - (this.#paths.size > 0 ? 1 : 0)
    return others > 0 || (this.#paths.size > 0 && request.headers.upgrade?.toLowerCase() === 'websocket')
  }

  add(path: string, accept: Accept): void {
    if (this.#paths.has(path)) throw new RangeError(`a brain is attached to ${path} already`)
    if (this.#paths.size === 0) this.#listen()
    this.#paths.set(path, accept)
  }

  remove(path: string): void {
    if (!this.#paths.delete(path)) return
    if (this.#paths.size === 0) this.#stopListening()
  }

  readonly #onUpgrade: OnUpgrade = (request, socket, head) => {
    const [path = '', query = ''] = (request.url ?? '').split(/\?(.*)/s, 2)
    const accept = this.#paths.get(path)
    if (accept !== undefined) return accept(request, socket, head, query)
    // Another listener has its own paths, and answers what it does not know. With none but ours, this
    // socket would stay open for ever: Node leaves it alone once anyone listens for upgrades.
    if ((this.#server.listenerCount?.('upgrade') ?? 1) > 1) return
    socket.on('error', () => socket.destroy())
    socket.once('finish', () => socket.destroy())
    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
  }
}
