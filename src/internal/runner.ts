/**
 * One session's queues and the loop that feeds the brain: Python's `engine.py`. It knows frames,
 * not brains, and no socket: the host delivers what arrives and takes what leaves.
 */
import type { Frame, ResponseFrame, SpeechChunkFrame } from '../wire/frames.ts'
import type { Clock } from './clock.ts'
import type { CallContext } from './context.ts'
import { notImplemented } from './not-implemented.ts'

/** How the brain's side sends. */
export interface Emitter {
  /**
   * Queues a frame for the wire. Never waits. True: it is queued. False: it was dropped, because the
   * queue is full or the session is over, and the caller hears nothing of it.
   */
  send(frame: Frame): boolean
  /**
   * Takes back the chunks of these pieces of speech that are still in our own queue, in order. Their
   * starts and ends stay. Nobody calls it yet: Python does not do this, and the owner decides.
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
  /** Cuts every turn, ends every wait and runs `onSessionEnd`, for 5 seconds at most. Never rejects. */
  close(): Promise<void>
}

/** Makes the adapter of one session. The session's id comes later, in its first frame. */
export type SessionFactory = (emitter: Emitter) => SessionAdapter

/** What carries the session: one socket (`runSession`) or the shared connection (`serve`). */
export interface RunnerHost {
  /** The outbound queue went from empty to not empty: come and take. Called synchronously. */
  signalReady(runner: SessionRunner): void
  /** An `EndFrame` or a `CancelFrame` arrived and the session has closed, `onSessionEnd` included. */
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
  constructor(_options: SessionRunnerOptions) {
    notImplemented('SessionRunner', 1)
  }

  /** Starts the loop that feeds the adapter. */
  start(): void {
    notImplemented('SessionRunner.start', 1)
  }

  /** A frame arrived. A `ResponseFrame` goes straight to `settleResponse`. */
  enqueueInbound(_frame: Frame): void {
    notImplemented('SessionRunner.enqueueInbound', 1)
  }

  send(_frame: Frame): boolean {
    return notImplemented('SessionRunner.send', 1)
  }

  removeChunks(_speechIds: ReadonlySet<bigint>): readonly SpeechChunkFrame[] {
    return notImplemented('SessionRunner.removeChunks', 1)
  }

  /** The next frame to send, or null. */
  popOut(): Frame | null {
    return notImplemented('SessionRunner.popOut', 1)
  }

  get outEmpty(): boolean {
    return notImplemented('SessionRunner.outEmpty', 1)
  }

  /**
   * The socket is gone, or the host stops: closes the adapter. Resolves when `onSessionEnd` has
   * finished, also when an `EndFrame` had already begun the closing (Python issue 306: there the
   * session returned too early). Never rejects.
   */
  cancel(): Promise<void> {
    return notImplemented('SessionRunner.cancel', 1)
  }
}
