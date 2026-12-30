/**
 * A TCP proxy that breaks connections in the ways a network does. It knows nothing of WebSockets,
 * so a fault may land in the middle of a message.
 */
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net'

/** One connection: the side that dialled, and the side that serves. */
interface Pair {
  readonly dialled: Socket
  readonly served: Socket
  /** The serving side must not hear that the other one is gone. */
  halfOpen: boolean
}

export class FaultProxy implements AsyncDisposable {
  readonly #server: Server
  readonly #pairs = new Set<Pair>()
  #pieceBytes = 0
  #delayMs = 0

  private constructor(server: Server) {
    this.#server = server
  }

  /** Listens on a free port and passes everything on to `port` of this machine. */
  static async start(port: number): Promise<FaultProxy> {
    // Allowing half-open sockets keeps one side's FIN from ending the other before its bytes left.
    const server = createServer({ allowHalfOpen: true, noDelay: true })
    const proxy = new FaultProxy(server)
    server.on('connection', (dialled) => {
      proxy.#join(dialled, connect({ port, host: '127.0.0.1', noDelay: true, allowHalfOpen: true }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return proxy
  }

  get port(): number {
    return (this.#server.address() as AddressInfo).port
  }

  /** Both sides see a reset and no closing handshake: a process died, a router forgot. */
  cut(): void {
    for (const { dialled, served } of this.#pairs) {
      dialled.resetAndDestroy()
      served.resetAndDestroy()
    }
  }

  /**
   * The side that dialled is gone and the serving side is told nothing: no byte, no end, no reset.
   * What it still sends is taken, as a network does, and nobody answers.
   */
  leaveHalfOpen(): void {
    for (const pair of this.#pairs) {
      pair.halfOpen = true
      pair.dialled.destroy()
      pair.served.removeAllListeners('data')
      pair.served.resume()
    }
  }

  /** The side that dialled reads no more: buffers fill, and the rest stays with the serving side. */
  stopReading(): void {
    for (const { served } of this.#pairs) served.pause()
  }

  readAgain(): void {
    for (const { served } of this.#pairs) served.resume()
  }

  /** From now on bytes go on in pieces of this size, each in an event-loop turn of its own. */
  split(bytes: number): void {
    this.#pieceBytes = bytes
  }

  /** From now on everything arrives this much later, in its order. */
  delay(ms: number): void {
    this.#delayMs = ms
  }

  async [Symbol.asyncDispose](): Promise<void> {
    for (const { dialled, served } of this.#pairs) {
      dialled.destroy()
      served.destroy()
    }
    await new Promise((resolve) => this.#server.close(resolve))
  }

  #join(dialled: Socket, served: Socket): void {
    const pair: Pair = { dialled, served, halfOpen: false }
    this.#pairs.add(pair)
    this.#forward(pair, dialled, served)
    this.#forward(pair, served, dialled)
  }

  #forward(pair: Pair, from: Socket, to: Socket): void {
    let last: Promise<unknown> = Promise.resolve()
    const next = (step: () => void): void => {
      if (this.#delayMs > 0) setTimeout(step, this.#delayMs) // timers of one length keep their order
      else last = last.then(step)
    }
    from.on('data', (data: Buffer) => {
      if (this.#pieceBytes > 0) {
        for (let at = 0; at < data.length; at += this.#pieceBytes) {
          const piece = data.subarray(at, at + this.#pieceBytes)
          next(() => to.write(piece))
          last = last.then(() => new Promise((resolve) => setImmediate(resolve)))
        }
        return
      }
      next(() => to.write(data))
      // Someone who does not read must be felt by the sender, not hidden in buffers here.
      if (to.writableNeedDrain && !from.isPaused()) {
        from.pause()
        to.once('drain', () => from.resume())
      }
    })
    from.on('error', () => {})
    from.on('end', () => next(() => to.end()))
    from.on('close', () => {
      if (pair.halfOpen) return
      this.#pairs.delete(pair)
      next(() => to.destroy())
    })
  }
}
