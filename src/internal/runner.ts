/**
 * One session's queues and the loop that feeds the brain: Python's `engine.py`. It knows frames,
 * not brains, and no socket: the host delivers what arrives and takes what leaves.
 */
import { EndFrame, ErrorFrame, type Frame, type ResponseFrame, type SpeechChunkFrame } from '../wire/frames.ts'
import { ErrorCode } from '../wire/vocabulary.ts'
import type { Clock } from './clock.ts'
import { runInCall, type CallContext } from './context.ts'
import { DEFAULT_BULK_MAX, DEFAULT_PRIORITY_MAX, Lanes } from './lanes.ts'
import { log } from './logger.ts'
import { pyRepr } from './py-repr.ts'
import { isRefusedInit } from './refused-init.ts'
import { errorMessage } from './safe-text.ts'

/** How the brain's side sends. */
export interface Emitter {
  /**
   * Queues a frame for the wire. Never waits. True: it is queued. False: it was dropped, because the
   * queue is full or the session is over, and the caller hears nothing of it.
   */
  send(frame: Frame): boolean
  /**
   * Takes back the chunks of these pieces of speech that are still in our own queue, in order. Their
   * starts and ends stay. For an interruption: Python sends them, and Node throws them away.
   */
  removeChunks(speechIds: ReadonlySet<bigint>): readonly SpeechChunkFrame[]
}

/** The brain's side of one session: `BrainAdapter`. */
export interface SessionAdapter {
  /**
   * Handles one frame. The runner calls it for one frame at a time and waits for it, so it must
   * only wait for what is meant to hold up later frames: `onSessionStart`, `greet`, `onFinalize`,
   * `onError`. An interruption cuts turns without waiting for them.
   */
  handleFrame(frame: Frame): Promise<void>
  /** Voqalize answered a request. Called as the frame arrives, not through the queue. Never throws. */
  settleResponse(frame: ResponseFrame): void
  /** The connection is gone: no answer can come any more. May be called again. Never throws. */
  disconnected?(): void
  /** Cuts every turn, ends every wait and runs `onSessionEnd`, for 5 seconds at most. Never rejects. */
  close(): Promise<void>
}

/** Makes the adapter of one session. The session's id comes later, in its first frame. */
export type SessionFactory = (emitter: Emitter) => SessionAdapter

/** An app's message that the brain never gets because the call is ending. Its type only: what it holds is private. */
export function warnDroppedEvent(type: string): void {
  log.warning(`session: an app message of type ${pyRepr(type)} was dropped: the call is ending`)
}

/** What carries the session: one socket (`runSession`) or the shared connection (`serve`). */
export interface RunnerHost {
  /** The outbound queue went from empty to not empty: come and take. Called synchronously. */
  signalReady(runner: SessionRunner): void
  /** An `EndFrame` or a `CancelFrame` arrived, or the call was refused, and the session has closed, `onSessionEnd` included. */
  closeSession(runner: SessionRunner): void
}

export interface SessionRunnerOptions {
  readonly factory: SessionFactory
  readonly host: RunnerHost
  /** The feeder, and so every callback, runs inside it. Its `turnId` and `turn` are null. */
  readonly context: CallContext
  readonly clock: Clock
  /** `DEFAULT_BULK_MAX` when undefined. */
  readonly bulkMax?: number | undefined
  /** `DEFAULT_PRIORITY_MAX` when undefined. */
  readonly priorityMax?: number | undefined
}

export class SessionRunner implements Emitter {
  readonly #host: RunnerHost
  readonly #context: CallContext
  readonly #in: Lanes
  readonly #out: Lanes
  readonly #adapter: SessionAdapter
  /** At this depth or below, a queue that was full is no longer called congested. */
  readonly #lowWatermark: number
  /** The first `SessionStartFrame`. Only that one can refuse the call. */
  #first: Frame | null = null
  #inCongested = false
  #outCongested = false
  /** Wakes the feeder. Replaced each time it waits. */
  #arrived = Promise.withResolvers<void>()
  /** The deliveries of congestion errors, one after another. They do not wait for the feeder. */
  #errors: Promise<void> = Promise.resolve()
  /** Set when the closing begins: nothing more reaches the brain. */
  #closing: Promise<void> | null = null
  /** Set when `onSessionEnd` has finished: nothing more leaves. What it sends still does, as in Python. */
  #over = false

  constructor(options: SessionRunnerOptions) {
    const bulkMax = options.bulkMax ?? DEFAULT_BULK_MAX
    const priorityMax = options.priorityMax ?? DEFAULT_PRIORITY_MAX
    this.#host = options.host
    this.#context = options.context
    this.#in = new Lanes({ priorityMax, bulkMax, label: 'inbound' })
    this.#out = new Lanes({ priorityMax, bulkMax, label: 'outbound' })
    this.#lowWatermark = Math.max(1, Math.floor(bulkMax / 2))
    // Last: it is given this runner, and may use it at once.
    this.#adapter = options.factory(this)
  }

  /** Starts the loop that feeds the adapter. */
  start(): void {
    void runInCall(this.#context, () => this.#feed())
  }

  /** A frame arrived. A `ResponseFrame` goes straight to `settleResponse`. */
  enqueueInbound(frame: Frame): void {
    // Also while the session closes: `onSessionEnd` may still ask for something. A Finalize does not
    // get through then, as in Python, whose feeder is the one that closes.
    if (frame.frame === 'ResponseFrame') {
      if (!this.#over) this.#adapter.settleResponse(frame)
      return
    }
    if (this.#closing !== null) {
      const { frame: kind } = frame
      if (kind === 'RTVIFrame') runInCall(this.#context, () => warnDroppedEvent(frame.type))
      return
    }
    if (frame.frame === 'SessionStartFrame') this.#first ??= frame
    if (this.#in.put(frame)) {
      this.#arrived.resolve()
    } else if (!this.#inCongested) {
      this.#inCongested = true
      this.#tellCongested('voqalize: inbound queue full; dropping data frames until consumer catches up')
    }
  }

  send(frame: Frame): boolean {
    if (this.#over) return false
    const wasEmpty = this.outEmpty
    if (!this.#out.put(frame)) {
      if (!this.#outCongested) {
        this.#outCongested = true
        this.#tellCongested('voqalize: outbound queue full; dropping data frames until wire catches up')
      }
      return false
    }
    if (wasEmpty) this.#host.signalReady(this)
    return true
  }

  removeChunks(speechIds: ReadonlySet<bigint>): readonly SpeechChunkFrame[] {
    const removed = this.#out.removeChunks(speechIds)
    this.#checkOutbound()
    return removed
  }

  /** The next frame to send, or null. */
  popOut(): Frame | null {
    const frame = this.#out.pop()
    this.#checkOutbound()
    return frame
  }

  get outEmpty(): boolean {
    return this.#out.depth === 0
  }

  /**
   * The socket is gone, or the host stops: closes the adapter. Resolves when `onSessionEnd` has
   * finished, also when an `EndFrame` had already begun the closing (Python issue 306: there the
   * session returned too early). Never rejects.
   */
  cancel(): Promise<void> {
    return this.#close()
  }

  /**
   * A `SessionStartFrame` arrived whose `init` cannot be read. Tells Voqalize, closes the session and then the
   * host's side, as an `EndFrame` does. False: the session has begun already, and nothing was done.
   */
  refuse(error: Error): boolean {
    if (this.#first !== null || this.#closing !== null) return false
    runInCall(this.#context, () => this.#refuse(error))
    return true
  }

  /** The socket is gone: a request that waits for an answer, or begins now, would wait for nothing. */
  disconnected(): void {
    runInCall(this.#context, () => this.#adapter.disconnected?.())
  }

  /**
   * The host is done with this session, after `cancel()`: nothing more is sent. What still waits is
   * let go, because a brain that somebody keeps leads here, and would keep what the call said.
   */
  release(): void {
    this.#over = true
    this.#out.clear()
    this.disconnected()
  }

  async #feed(): Promise<void> {
    while (this.#closing === null) {
      const frame = this.#in.pop()
      if (frame === null) {
        this.#arrived = Promise.withResolvers()
        await this.#arrived.promise
        continue
      }
      await this.#deliver(frame)
      if (this.#in.depth <= this.#lowWatermark) this.#inCongested = false
      // Both end the session. An `EndFrame` waited behind what was queued, a `CancelFrame` did not.
      if (frame.frame !== 'EndFrame' && frame.frame !== 'CancelFrame') continue
      if (this.#closing !== null) return // the socket closed meanwhile, and the host knows
      await this.#finish()
    }
  }

  async #finish(): Promise<void> {
    await this.#close()
    try {
      this.#host.closeSession(this)
    } catch (error) {
      log.error('session: host.closeSession threw', error)
    }
  }

  /** Python leaves such a call open and silent, until the caller gives up. */
  #refuse(error: Error): void {
    const why = errorMessage(error)
    log.error(`session: the call is refused: ${why}`)
    this.send(new ErrorFrame({ code: ErrorCode.PROTOCOL, message: why, fatal: true }))
    this.send(new EndFrame())
    void this.#finish()
  }

  async #deliver(frame: Frame): Promise<void> {
    try {
      await this.#adapter.handleFrame(frame)
    } catch (error) {
      if (frame === this.#first && isRefusedInit(error) && this.#closing === null) return this.#refuse(error)
      log.error(`session: adapter.handleFrame failed for ${frame.frame}`, error)
    }
  }

  #checkOutbound(): void {
    if (this.#out.depth <= this.#lowWatermark) this.#outCongested = false
  }

  #tellCongested(message: string): void {
    const frame = new ErrorFrame({ code: ErrorCode.OVERLOAD, message, fatal: false })
    // In the call's context: a drop may be noticed inside a turn, or on the socket's own event.
    this.#errors = this.#errors.then(() =>
      runInCall(this.#context, () => (this.#closing === null ? this.#deliver(frame) : undefined)),
    )
  }

  #close(): Promise<void> {
    if (this.#closing === null) {
      // Set before anything runs: closing calls into the brain, which may close the socket, and that
      // calls us again.
      const { promise, resolve } = Promise.withResolvers<void>()
      this.#closing = promise
      this.#arrived.resolve()
      void runInCall(this.#context, () => this.#closeAdapter()).then(resolve)
    }
    return this.#closing
  }

  async #closeAdapter(): Promise<void> {
    for (const frame of this.#in.clear()) {
      if (frame.frame === 'RTVIFrame') warnDroppedEvent(frame.type)
      else log.debug(`session: a ${frame.frame} was not handled: the session closes`)
    }
    try {
      await this.#adapter.close()
    } catch (error) {
      log.error('session: adapter.close failed', error)
    }
    this.#over = true
  }
}
