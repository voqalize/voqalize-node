/**
 * An open connection to Voqalize, for `runSession`, when your server does not use `ws`. Write one
 * around your own socket. `runSession` never closes it: do that when it returns.
 */
export interface Channel {
  /** Sends one message. Wait here while your socket is full. */
  send(data: Uint8Array): Promise<void> | void
  /** The next message. Reject when the socket is closed: that is how the call ends. */
  recv(): Promise<Uint8Array>
}

/** The part of a `ws` WebSocket that `runSession` uses. Every `WebSocket` of `ws` fits. */
export interface SessionSocket {
  readonly readyState: number
  readonly bufferedAmount: number
  send(data: Uint8Array, options: { binary?: boolean }, callback?: (error?: Error) => void): void
  close(code?: number, reason?: string): void
  terminate(): void
  pause(): void
  resume(): void
  on(event: 'message', listener: (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => void): unknown
  on(event: 'close', listener: (code: number, reason: Buffer) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  off(event: 'message', listener: (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => void): unknown
  off(event: 'close', listener: (code: number, reason: Buffer) => void): unknown
  off(event: 'error', listener: (error: Error) => void): unknown
}
