/** Takes frames out of one session's queue and gives their bytes to its socket, in order. */
import type { Frame } from '../wire/frames.ts'
import type { WireSerializer } from '../wire/serializer.ts'
import type { Clock, Timer } from './clock.ts'
import type { Connection } from './connection.ts'
import { log } from './logger.ts'
import type { SessionRunner } from './runner.ts'

/** The most that may wait inside `ws`. Past it frames stay in our own queue, where they can be dropped. */
export const MAX_BUFFERED_BYTES = 64 * 1024
/** How soon to look again at a socket that is full of bytes that are not ours, so that no `send` of ours will tell. */
const LOOK_AGAIN_MS = 20

export class SocketWriter {
  readonly #connection: Pick<Connection, 'send' | 'bufferedAmount'>
  readonly #runner: Pick<SessionRunner, 'popOut' | 'outEmpty'>
  readonly #serializer: Pick<WireSerializer, 'serialize'>
  readonly #clock: Clock
  /** Sends that have not settled. */
  #inFlight = 0
  #writing = false
  #stopped = false
  #lookAgain: Timer | null = null
  /** Called when everything is sent, or nothing more will be. */
  #flushed = new Set<() => void>()

  constructor(options: {
    readonly connection: Pick<Connection, 'send' | 'bufferedAmount'>
    readonly runner: Pick<SessionRunner, 'popOut' | 'outEmpty'>
    readonly serializer: Pick<WireSerializer, 'serialize'>
    readonly clock: Clock
  }) {
    this.#connection = options.connection
    this.#runner = options.runner
    this.#serializer = options.serializer
    this.#clock = options.clock
  }

  /**
   * Something waits. Writes while `bufferedAmount` is under the limit, looking at it before each
   * `send`, and goes on when the socket has room. A frame that cannot be encoded is logged and
   * skipped. The host's `signalReady` calls this.
   */
  ready(): void {
    // A send may lead back here. The loop that runs sees what was added.
    if (this.#writing) return
    this.#writing = true
    try {
      while (!this.#stopped && this.#connection.bufferedAmount < MAX_BUFFERED_BYTES) {
        const frame = this.#runner.popOut()
        if (frame === null) break
        this.#write(frame)
      }
    } finally {
      this.#writing = false
    }
    if (!this.#stopped && !this.#runner.outEmpty && this.#inFlight === 0) {
      this.#lookAgain ??= this.#clock.setTimer(() => {
        this.#lookAgain = null
        this.ready()
      }, LOOK_AGAIN_MS)
    }
    if (this.#done) this.#tellFlushed()
  }

  /** Resolves when the queue is empty and sent, after `withinMs`, or when the socket is gone. Never rejects. */
  flush(withinMs: number): Promise<void> {
    if (this.#done) return Promise.resolve()
    const { promise, resolve } = Promise.withResolvers<void>()
    const timer = this.#clock.setTimer(resolve, withinMs)
    this.#flushed.add(resolve)
    return promise.then(() => {
      timer.cancel()
      this.#flushed.delete(resolve)
    })
  }

  /** Writes nothing more. */
  stop(): void {
    this.#stopped = true
    this.#lookAgain?.cancel()
    this.#tellFlushed()
  }

  get #done(): boolean {
    return this.#stopped || (this.#inFlight === 0 && this.#runner.outEmpty)
  }

  #tellFlushed(): void {
    for (const resolve of this.#flushed) resolve()
  }

  #write(frame: Frame): void {
    let bytes: Uint8Array
    try {
      bytes = this.#serializer.serialize(frame)
    } catch (error) {
      log.error(`session: serialize failed for ${frame.frame}`, error)
      return
    }
    this.#inFlight++
    // Promise.try: a send that throws means that the socket is gone, too.
    Promise.try(() => this.#connection.send(bytes)).then(
      () => {
        this.#inFlight--
        this.ready()
      },
      () => {
        this.#inFlight--
        this.stop()
      },
    )
  }
}
