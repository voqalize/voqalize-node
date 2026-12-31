/**
 * The connections that this side opens: connecting, connecting again, keepalive and closing. Both
 * wires use one `Connector`, and add only how a message is framed.
 *
 * A drop is acted on by whoever is receiving, and by a sender only when nobody is. So every message
 * that the old connection delivered is read before `onReconnect` tears its sessions down.
 */
import { Agent } from 'node:https'
import { WebSocket } from 'ws'
import type { Clock } from '../internal/clock.ts'
import { keepAlive } from '../internal/keep-alive.ts'
import { log } from '../internal/logger.ts'
import { handled, isStrayPromise, refusePromises } from '../internal/promises.ts'
import { pyRepr } from '../internal/py-repr.ts'
import { errorMessage } from '../internal/safe-text.ts'
import { systemClock } from '../internal/system-clock.ts'
import { AuthRejected, PermanentClose, WireClosed } from './errors.ts'

/** Called after the connection dropped and was opened again. The sessions it carried are gone. */
export type OnReconnect = () => Promise<void> | void

/** Where to connect, and how to try again. Only `url` is required. */
export interface WireConfig {
  readonly url: string
  /** How long to wait before the first new attempt. 100 by default. */
  readonly initialBackoffMs?: number | undefined
  /** The longest wait between attempts. 60000 by default. */
  readonly maxBackoffMs?: number | undefined
  /** How much longer each wait is than the one before. 2 by default. */
  readonly backoffMultiplier?: number | undefined
  /** How much of each wait is random: 0.1, the default, is up to 10% more or less. */
  readonly backoffJitter?: number | undefined
  /** How long one attempt may take. 10000 by default. */
  readonly connectTimeoutMs?: number | undefined
  /** HTTP headers to send when connecting. */
  readonly headers?: Readonly<Record<string, string>> | null | undefined
  /** Gives more headers, asked again at every attempt, for a token that expires. */
  readonly headersProvider?: (() => Readonly<Record<string, string>>) | null | undefined
}

/** For the SDK itself and its tests. @internal */
export interface WireInternals {
  readonly clock?: Clock | undefined
  /** A number from 0 up to 1, as `Math.random`. */
  readonly random?: (() => number) | undefined
  /** The connection dropped, and everything it delivered has been read. Long before `onReconnect`, maybe. Must not throw. */
  readonly onLost?: (() => void) | undefined
}

/** The largest message that is read, as in Python. */
export const MAX_MESSAGE_BYTES = 1024 * 1024
/** How long the other side may take to answer a close, before the socket is dropped. */
export const CLOSE_TIMEOUT_MS = 10_000

/** Voqalize has no agent for this connection. It never will: do not connect again. */
const CLOSE_NO_AGENT = 4000
/** The key is wrong. It will not be right at the next attempt either. */
const REFUSED = new Set([401, 403])
/** The bytes that name the session at the start of each message of a `MultiplexedWire`. */
const SESSION_ID_LENGTH = 16
/** With this many messages unread, the socket is paused, and at the second number read again. */
const PAUSE_AT = 16
const RESUME_AT = 4
/** With more than this waiting in the socket, it takes nothing more. The limit of Python's client. */
const WRITE_LIMIT = 32 * 1024

/** The other side answered the upgrade with an HTTP status. @internal */
export class RefusedUpgrade extends Error {
  readonly status: number
  constructor(status: number) {
    super(`the server answered with HTTP ${status}`)
    this.status = status
  }
}

/** An attempt to connect took too long. @internal */
export class ConnectTimeout extends Error {
  constructor() {
    super('timed out')
  }
}

/** How a connection ended. `failure` is what broke it, when `ws` said so. @internal */
export interface LinkEnd {
  readonly code: number
  readonly reason: string
  readonly failure: Error | null
}

/** One open socket. A text message is kept as null. @internal */
export class Link {
  readonly inbox: (Uint8Array | null)[] = []
  /** Set once the socket has closed. */
  closed: LinkEnd | null = null
  readonly gone: Promise<void>

  #ws: WebSocket
  #clock: Clock
  #resolveGone: () => void
  #arrived = Promise.withResolvers<void>()
  #sending: ((sent: boolean) => void) | null = null
  #closing = false

  constructor(ws: WebSocket, clock: Clock) {
    this.#ws = ws
    this.#clock = clock
    const { promise, resolve } = Promise.withResolvers<void>()
    this.gone = promise
    this.#resolveGone = resolve
    // Before the socket is open: a message can come right behind the upgrade.
    ws.on('message', (data, isBinary) => {
      // Nobody reads these. Kept, they would pause the socket again before the peer's answer is read.
      if (this.#closing) return
      this.inbox.push(isBinary ? bytesOf(data) : null)
      if (this.inbox.length >= PAUSE_AT) ws.pause()
      this.wake()
    })
  }

  /** The socket has closed. */
  ended(end: LinkEnd): void {
    this.closed = end
    this.#sending?.(false)
    this.#resolveGone()
    this.wake()
  }

  /** The next message that has arrived already. */
  take(): Uint8Array | null {
    const message = this.inbox.shift()!
    if (this.inbox.length <= RESUME_AT && this.#ws.isPaused) this.#ws.resume()
    return message
  }

  /** Resolves at the next message, or when the connection ends. */
  arrival(): Promise<void> {
    return this.#arrived.promise
  }

  wake(): void {
    this.#arrived.resolve()
    this.#arrived = Promise.withResolvers()
  }

  /** Resolves with true when the bytes have left, and with false when the socket closed first. One at a time. */
  send(payload: Uint8Array): Promise<boolean> {
    return new Promise((resolve) => {
      this.#sending = resolve
      this.#ws.send(payload, { binary: true }, (error) => resolve(!error))
    })
  }

  /** Sends, and waits for nothing. */
  push(payload: Uint8Array): void {
    this.#ws.send(payload, { binary: true }, () => {})
  }

  /** How many bytes the socket has not taken yet. */
  get waiting(): number {
    return this.#ws.bufferedAmount
  }

  /** Closes the socket, politely at first. */
  async close(code: number): Promise<void> {
    this.#closing = true
    this.#sending?.(false)
    if (this.closed !== null) return
    // A paused socket would never read the answer.
    this.#ws.resume()
    try {
      this.#ws.close(code)
    } catch {
      this.#ws.terminate()
    }
    const limit = this.#clock.setTimer(() => this.#ws.terminate(), CLOSE_TIMEOUT_MS)
    await this.gone
    limit.cancel()
  }
}

/** The bytes of a message of `ws`, without a copy. */
export function bytesOf(data: Buffer | ArrayBuffer | Buffer[]): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  const buffer = Array.isArray(data) ? Buffer.concat(data) : data
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
}

/** Goes through the proxy that the environment names, as Python's client does. */
function proxyOptions(url: string): { agent?: Agent } {
  const { HTTPS_PROXY, https_proxy } = process.env
  return (HTTPS_PROXY || https_proxy) && /^(wss|https):/i.test(url) ? { agent: new Agent({ proxyEnv: process.env }) } : {}
}

/** One attempt to connect. `stop` ends it, and `link` then rejects with that error. @internal */
export function openLink(
  url: string,
  headers: Readonly<Record<string, string>>,
  clock: Clock,
  timeoutMs = 10_000,
): { readonly link: Promise<Link>; readonly stop: (why: Error) => void } {
  let stop = (_why: Error): void => {}
  const opened = new Promise<Link>((resolve, reject) => {
    const options = {
      headers,
      followRedirects: true,
      perMessageDeflate: false,
      maxPayload: MAX_MESSAGE_BYTES,
      // For a peer that begins to close and never ends. The types of `ws` do not know it yet.
      closeTimeout: CLOSE_TIMEOUT_MS,
      ...proxyOptions(url),
    }
    const ws = new WebSocket(url, options)
    const link = new Link(ws, clock)
    // The first failure says why; `terminate` adds one of its own.
    let failure: Error | null = null
    stop = (why) => {
      failure ??= why
      ws.terminate()
    }
    const limit = clock.setTimer(() => stop(new ConnectTimeout()), timeoutMs)
    ws.on('open', () => {
      limit.cancel()
      keepAlive(ws, clock)
      resolve(link)
    })
    ws.on('unexpected-response', (_request, response) => stop(new RefusedUpgrade(response.statusCode ?? 0)))
    // For the socket's whole life: an 'error' that nobody listens to ends the process.
    ws.on('error', (error) => {
      failure ??= error
    })
    ws.on('close', (code, reason) => {
      limit.cancel()
      link.ended({ code, reason: reason.toString(), failure })
      reject(failure ?? new Error('the connection closed before it was open'))
    })
  })
  return { link: opened, stop: (why) => stop(why) }
}

/** Connecting, connecting again and closing, for both wires. */
class Connector {
  #config: WireConfig
  #onReconnect: OnReconnect | null
  #clock: Clock
  #random: () => number
  #onLost: (() => void) | undefined

  #started = false
  #link: Link | null = null
  #closing: Promise<void> | null = null
  #permanent: PermanentClose | null = null
  /** Someone is connecting. */
  #dialing = false
  /** How many calls of `recv` are waiting or acting on a drop. */
  #receiving = 0
  /** Ends the attempt, or the wait between two, that is under way. */
  #interrupt: (() => void) | null = null
  #changed = Promise.withResolvers<void>()
  /** The last message to send. The next one goes after it. */
  #last: Promise<void> = Promise.resolve()
  /** The bytes that `offer` has taken and not yet given to the socket. */
  #offered = 0

  constructor(config: WireConfig, onReconnect: OnReconnect | null | undefined, internals: WireInternals = {}) {
    refusePromises(config, 'wire')
    this.#config = config
    this.#onReconnect = onReconnect ?? null
    this.#clock = internals.clock ?? systemClock
    this.#random = internals.random ?? Math.random
    this.#onLost = internals.onLost
  }

  async start(): Promise<void> {
    this.#check()
    if (this.#started) return
    this.#started = true
    await this.#dial(true)
    this.#check()
  }

  send(payload: Uint8Array): Promise<void> {
    const sent = this.#last.then(() => this.#send(payload))
    this.#last = sent.catch(() => {})
    return sent
  }

  offer(payload: Uint8Array): boolean {
    const link = this.#link
    if (link === null || link.closed !== null || link.waiting + this.#offered > WRITE_LIMIT) return false
    this.#offered += payload.length
    this.#last = this.#last.then(() => {
      this.#offered -= payload.length
      link.push(payload) // to this socket only: if it has closed since, the message is lost
    })
    return true
  }

  async recv(): Promise<Uint8Array> {
    this.#receiving++
    try {
      for (;;) {
        this.#check()
        const link = this.#link
        if (link !== null && link.inbox.length > 0) {
          const message = link.take()
          if (message === null) throw new RangeError('wire received TEXT websocket frame; expected BINARY')
          return message
        }
        if (link !== null && link.closed === null) await link.arrival()
        else await this.#renew(link, true)
      }
    } finally {
      this.#receiving--
      // A sender may have left a drop to this call, which ended without acting on it.
      if (this.#receiving === 0) this.#notify()
    }
  }

  close(code: number): Promise<void> {
    this.#closing ??= this.#close(code)
    return this.#closing
  }

  async #close(code: number): Promise<void> {
    const link = this.#link
    this.#link = null
    this.#interrupt?.()
    this.#notify()
    link?.wake()
    await link?.close(code)
  }

  async #send(payload: Uint8Array): Promise<void> {
    for (;;) {
      this.#check()
      const link = this.#link
      if (link === null || link.closed !== null) await this.#renew(link, false)
      else if (await link.send(payload)) return
      else if (this.#closing === null) await link.gone
    }
  }

  #check(): void {
    if (this.#permanent !== null) throw this.#permanent
    if (this.#closing !== null) throw new WireClosed('Wire was closed by caller')
  }

  /** `lost` is not usable: waits for the next connection, or makes it. */
  async #renew(lost: Link | null, receiving: boolean): Promise<void> {
    if (!this.#started || this.#dialing || (!receiving && this.#receiving > 0)) {
      await this.#changed.promise
      return
    }
    if (lost?.closed != null) {
      const { code, reason } = lost.closed
      log.info(`wire: connection closed code=${code} reason=${pyRepr(reason)}`)
      this.#link = null
      this.#onLost?.()
      if (code === CLOSE_NO_AGENT) {
        this.#permanent = new PermanentClose(code, reason)
        this.#notify()
        return
      }
    }
    await this.#dial(false)
    if (this.#link === null || this.#onReconnect === null) return
    try {
      await this.#onReconnect()
    } catch (error) {
      log.error('wire: on_reconnect callback raised', error)
    }
  }

  /** Tries until it is connected, refused for good, or closed. Rejects only with what `headersProvider` throws. */
  async #dial(first: boolean): Promise<void> {
    const { url, headers, headersProvider } = this.#config
    const { initialBackoffMs = 100, maxBackoffMs = 60_000, backoffMultiplier = 2 } = this.#config
    this.#dialing = true
    try {
      let delay = initialBackoffMs
      for (let attempt = 1; this.#closing === null; attempt++) {
        const given = headersProvider?.()
        if (isStrayPromise(given, 'wire: headersProvider')) {
          throw new TypeError('wire: headersProvider must return the headers at once, not a promise: it may not be async')
        }
        const all = { ...headers, ...given }
        refusePromises(all, 'wire: headers')
        try {
          const link = await this.#open(url, all)
          if (this.#closing !== null) return void link.close(1000)
          this.#link = link
          log.info(`wire: connected to ${url.split('?', 1)[0]} (attempt ${attempt}, first=${first})`)
          return
        } catch (error) {
          if (this.#closing !== null) return
          if (error instanceof RefusedUpgrade && REFUSED.has(error.status)) {
            this.#permanent = new AuthRejected(error.status)
            log.error(`wire: connect attempt ${attempt} refused; not retrying: ${this.#permanent.message}`)
            return
          }
          log.warning(`wire: connect attempt ${attempt} failed (${errorMessage(error)}); retrying in ${(delay / 1000).toFixed(2)}s`)
        }
        await this.#pause(this.#jitter(delay))
        delay = Math.min(delay * backoffMultiplier, maxBackoffMs)
      }
    } finally {
      this.#dialing = false
      this.#interrupt = null
      this.#notify()
    }
  }

  /** One attempt. */
  #open(url: string, headers: Record<string, string>): Promise<Link> {
    const { link, stop } = openLink(url, headers, this.#clock, this.#config.connectTimeoutMs)
    this.#interrupt = () => stop(new WireClosed('Wire was closed by caller'))
    return link
  }

  /** Waits between two attempts, unless it is closed first. */
  #pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = this.#clock.setTimer(resolve, ms)
      this.#interrupt = () => {
        timer.cancel()
        resolve()
      }
    })
  }

  #jitter(delay: number): number {
    const jitter = this.#config.backoffJitter ?? 0.1
    return jitter <= 0 ? delay : delay * (1 + jitter * (2 * this.#random() - 1))
  }

  #notify(): void {
    this.#changed.resolve()
    this.#changed = Promise.withResolvers()
  }
}

/**
 * A connection that carries one session, and connects again when it drops. Most brains never need
 * it: `runSession`, `attach` and `serve` open their own.
 */
export class Wire {
  #connector: Connector

  constructor(config: WireConfig, onReconnect?: OnReconnect | null) {
    this.#connector = new Connector(config, onReconnect)
  }

  /** The same with a clock and a dice of the caller's. @internal */
  static withInternals(
    config: WireConfig,
    onReconnect: OnReconnect | null | undefined,
    internals: WireInternals,
  ): Wire {
    const wire = new Wire(config, onReconnect)
    wire.#connector = new Connector(config, onReconnect, internals)
    return wire
  }

  /** Connects. Resolves once connected, and rejects with `PermanentClose` if that can never work. */
  start(): Promise<void> {
    return handled(this.#connector.start())
  }

  /** Sends one message, waiting for a new connection if the old one dropped. */
  send(payload: Uint8Array): Promise<void> {
    return this.#connector.send(payload)
  }

  /** The next message. */
  recv(): Promise<Uint8Array> {
    return handled(this.#recv())
  }

  /** Closes the connection for good. */
  close(code = 1000): Promise<void> {
    return this.#connector.close(code)
  }

  async #recv(): Promise<Uint8Array> {
    const message = await this.#connector.recv()
    if (message.length === 0) throw new RangeError('wire received empty websocket message')
    return message
  }
}

function messageOf(sessionId: Uint8Array, payload: Uint8Array): Uint8Array {
  const message = new Uint8Array(SESSION_ID_LENGTH + payload.length)
  message.set(sessionId)
  message.set(payload, SESSION_ID_LENGTH)
  return message
}

/**
 * A connection that carries every session of one agent, and connects again when it drops. Each
 * message starts with the 16 bytes that name its session. `serve` uses one.
 */
export class MultiplexedWire {
  #connector: Connector

  constructor(config: WireConfig, onReconnect?: OnReconnect | null) {
    this.#connector = new Connector(config, onReconnect)
  }

  /** The same with a clock and a dice of the caller's. @internal */
  static withInternals(
    config: WireConfig,
    onReconnect: OnReconnect | null | undefined,
    internals: WireInternals,
  ): MultiplexedWire {
    const wire = new MultiplexedWire(config, onReconnect)
    wire.#connector = new Connector(config, onReconnect, internals)
    return wire
  }

  /** Connects. Resolves once connected, and rejects with `PermanentClose` if that can never work. */
  start(): Promise<void> {
    return handled(this.#connector.start())
  }

  /** Sends one message of the session that the 16 bytes of `sessionId` name. */
  send(sessionId: Uint8Array, payload: Uint8Array): Promise<void> {
    if (sessionId.length !== SESSION_ID_LENGTH) {
      const problem = `session_id must be exactly ${SESSION_ID_LENGTH} bytes, got ${sessionId.length}`
      return handled(Promise.reject(new RangeError(problem)))
    }
    return this.#connector.send(messageOf(sessionId, payload))
  }

  /**
   * Sends one message if the socket has room for it now, behind what was sent before. It never goes out
   * on a later connection. False: there is no room, or no connection. @internal
   */
  offer(sessionId: Uint8Array, payload: Uint8Array): boolean {
    return this.#connector.offer(messageOf(sessionId, payload))
  }

  /** The next message: the 16 bytes that name its session, then its content. */
  recv(): Promise<[sessionId: Uint8Array, payload: Uint8Array]> {
    return handled(this.#recv())
  }

  /** Closes the connection for good. */
  close(code = 1000): Promise<void> {
    return this.#connector.close(code)
  }

  async #recv(): Promise<[sessionId: Uint8Array, payload: Uint8Array]> {
    const message = await this.#connector.recv()
    if (message.length < SESSION_ID_LENGTH) {
      throw new RangeError(
        `multiplexed wire received short message (${message.length} bytes); need at least ${SESSION_ID_LENGTH}`,
      )
    }
    return [message.subarray(0, SESSION_ID_LENGTH), message.subarray(SESSION_ID_LENGTH)]
  }
}
