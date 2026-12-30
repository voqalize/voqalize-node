/** Takes frames out of one session's queue and gives their bytes to its socket, in order. */
import type { WireSerializer } from '../wire/serializer.ts'
import type { Clock } from './clock.ts'
import type { Connection } from './connection.ts'
import { notImplemented } from './not-implemented.ts'
import type { SessionRunner } from './runner.ts'

/** The most that may wait inside `ws`. Past it frames stay in our own queue, where they can be dropped. */
export const MAX_BUFFERED_BYTES = 64 * 1024

export class SocketWriter {
  constructor(_options: {
    readonly connection: Pick<Connection, 'send' | 'bufferedAmount'>
    readonly runner: Pick<SessionRunner, 'popOut' | 'outEmpty'>
    readonly serializer: Pick<WireSerializer, 'serialize'>
    readonly clock: Clock
  }) {
    notImplemented('SocketWriter', 1)
  }

  /**
   * Something waits. Writes while `bufferedAmount` is under the limit, looking at it before each
   * `send`, and goes on when the socket has room. A frame that cannot be encoded is logged and
   * skipped. The host's `signalReady` calls this.
   */
  ready(): void {
    notImplemented('SocketWriter.ready', 1)
  }

  /** Resolves when the queue is empty and sent, after `withinMs`, or when the socket is gone. Never rejects. */
  flush(_withinMs: number): Promise<void> {
    return notImplemented('SocketWriter.flush', 1)
  }

  /** Writes nothing more. */
  stop(): void {
    notImplemented('SocketWriter.stop', 1)
  }
}
