import { AsyncLocalStorage } from 'node:async_hooks'
import type { Connection } from '../internal/connection.ts'
import { log } from '../internal/logger.ts'
import { handled, isStrayPromise } from '../internal/promises.ts'
import { errorMessage } from '../internal/safe-text.ts'
import { bytesOf } from '../wire/transport.ts'
import type { Channel, SessionSocket } from './channel.ts'

type Handlers = Parameters<Connection['open']>[0]

/** A `Connection` that the session can let go of: the socket belongs to the caller. */
export interface HostedConnection extends Connection {
  /** Whether `terminate` can end it. It cannot end a `Channel`. */
  readonly droppable: boolean
  /** Delivers nothing more. A socket that is still open keeps only what it needs to close safely. */
  release(): void
}

/** The `Connection` over a `ws` socket or a `Channel`. A `Channel` has `recv`; a socket has not. */
export function connect(socket: Channel | SessionSocket): HostedConnection {
  if ('recv' in socket) return new ChannelConnection(socket)
  if (typeof socket.on === 'function' && typeof socket.terminate === 'function') return new SocketConnection(socket)
  const why = isStrayPromise(socket, 'runSession: the socket') ? ', not a promise of one' : ''
  throw new TypeError(`the socket must be a WebSocket of the ws package, or a Channel with send() and recv()${why}`)
}

const CLOSED = 3
const closedError = (): Error => new Error('the socket is closed')

/** Sends that wait for their answer. All of them fail when the socket closes. */
class Unsettled {
  readonly #rejects = new Set<(error: Error) => void>()

  get size(): number {
    return this.#rejects.size
  }

  add(begin: (settle: (error?: unknown) => void) => void): Promise<void> {
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    this.#rejects.add(reject)
    const settle = (error?: unknown): void => {
      this.#rejects.delete(reject)
      if (error == null) resolve()
      else reject(error)
    }
    try {
      begin(settle)
    } catch (error) {
      settle(error ?? closedError())
    }
    return handled(promise)
  }

  failAll(): void {
    for (const reject of this.#rejects) reject(closedError())
    this.#rejects.clear()
  }
}

class SocketConnection implements HostedConnection {
  readonly droppable = true
  readonly #socket: SessionSocket
  readonly #unsettled = new Unsettled()
  #handlers: Handlers | null = null
  #gone: boolean

  /** Listens for errors from now on: an 'error' that nobody listens to ends the process. */
  constructor(socket: SessionSocket) {
    this.#socket = socket
    this.#gone = socket.readyState === CLOSED
    if (this.#gone) return
    socket.on('error', this.#onError)
    socket.on('close', this.#onClose)
  }

  open(handlers: Handlers): void {
    // The socket's events come from outside the call.
    this.#handlers = {
      message: AsyncLocalStorage.bind((payload) => handlers.message(payload)),
      closed: AsyncLocalStorage.bind(() => handlers.closed()),
    }
    if (this.#gone) queueMicrotask(() => this.#tellClosed())
    else this.#socket.on('message', this.#onMessage)
  }

  get bufferedAmount(): number {
    return this.#socket.bufferedAmount
  }

  send(payload: Uint8Array): Promise<void> {
    return this.#unsettled.add((settle) => {
      if (this.#gone) throw closedError()
      this.#socket.send(payload, { binary: true }, settle)
    })
  }

  close(code: number, reason: string): void {
    this.#socket.close(code, reason)
  }

  terminate(): void {
    this.#socket.terminate()
  }

  release(): void {
    this.#handlers = null
    this.#socket.off('message', this.#onMessage)
  }

  #tellClosed(): void {
    const handlers = this.#handlers
    this.#handlers = null
    handlers?.closed()
  }

  readonly #onMessage = (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean): void => {
    this.#handlers?.message(isBinary ? bytesOf(data) : null)
  }

  readonly #onError = (error: unknown): void => {
    log.info(`session: the socket failed: ${errorMessage(error)}`)
  }

  readonly #onClose = (): void => {
    this.#gone = true
    this.#socket.off('message', this.#onMessage)
    this.#socket.off('error', this.#onError)
    this.#socket.off('close', this.#onClose)
    this.#unsettled.failAll()
    this.#tellClosed()
  }
}

class ChannelConnection implements HostedConnection {
  readonly droppable = false
  readonly #channel: Channel
  readonly #unsettled = new Unsettled()
  #handlers: Handlers | null = null
  #gone = false

  constructor(channel: Channel) {
    this.#channel = channel
  }

  open(handlers: Handlers): void {
    this.#handlers = handlers
    // Not at once: a recv() that throws would call `closed` before this returns.
    queueMicrotask(() => void this.#receive())
  }

  get bufferedAmount(): number {
    return this.#unsettled.size > 0 ? Infinity : 0
  }

  send(payload: Uint8Array): Promise<void> {
    return this.#unsettled.add((settle) => {
      if (this.#gone) throw closedError()
      Promise.resolve(this.#channel.send(payload)).then(
        () => settle(),
        (error: unknown) => settle(error ?? closedError()),
      )
    })
  }

  /** The channel's owner closes it. */
  close(): void {}

  terminate(): void {}

  release(): void {
    this.#handlers = null
  }

  async #receive(): Promise<void> {
    while (this.#handlers !== null) {
      let data: unknown
      try {
        data = await this.#channel.recv()
      } catch {
        break // closed, or failed: the end of the connection either way
      }
      if (data == null) {
        // Asked again, it would answer the same at once, for ever.
        log.error('session: recv() of the channel gave nothing; it must reject when the socket is closed')
        break
      }
      const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : data
      this.#handlers?.message(bytes instanceof Uint8Array ? bytes : null)
    }
    this.#gone = true
    this.#unsettled.failAll()
    const handlers = this.#handlers
    this.#handlers = null
    handlers?.closed()
  }
}
