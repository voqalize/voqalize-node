import type { Clock } from '../internal/clock.ts'
import { notImplemented } from '../internal/not-implemented.ts'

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

/** For the SDK's own tests: a clock and a dice they control. @internal */
export interface WireInternals {
  readonly clock?: Clock | undefined
  /** A number from 0 up to 1, as `Math.random`. */
  readonly random?: (() => number) | undefined
}

/**
 * A connection that carries one session, and connects again when it drops. Most brains never need
 * it: `runSession`, `attach` and `serve` open their own.
 */
export class Wire {
  constructor(_config: WireConfig, _onReconnect?: OnReconnect | null) {
    notImplemented('Wire', 1)
  }

  /** The same with a clock and a dice of the caller's. @internal */
  static withInternals(
    _config: WireConfig,
    _onReconnect: OnReconnect | null | undefined,
    _internals: WireInternals,
  ): Wire {
    return notImplemented('Wire.withInternals', 1)
  }

  /** Connects. Resolves once connected, and rejects with `PermanentClose` if that can never work. */
  start(): Promise<void> {
    return notImplemented('Wire.start', 1)
  }

  /** Sends one message, waiting for a new connection if the old one dropped. */
  send(_payload: Uint8Array): Promise<void> {
    return notImplemented('Wire.send', 1)
  }

  /** The next message. */
  recv(): Promise<Uint8Array> {
    return notImplemented('Wire.recv', 1)
  }

  /** Closes the connection for good. */
  close(_code = 1000): Promise<void> {
    return notImplemented('Wire.close', 1)
  }
}

/**
 * A connection that carries every session of one agent, and connects again when it drops. Each
 * message starts with the 16 bytes that name its session. `serve` uses one.
 */
export class MultiplexedWire {
  constructor(_config: WireConfig, _onReconnect?: OnReconnect | null) {
    notImplemented('MultiplexedWire', 1)
  }

  /** The same with a clock and a dice of the caller's. @internal */
  static withInternals(
    _config: WireConfig,
    _onReconnect: OnReconnect | null | undefined,
    _internals: WireInternals,
  ): MultiplexedWire {
    return notImplemented('MultiplexedWire.withInternals', 1)
  }

  /** Connects. Resolves once connected, and rejects with `PermanentClose` if that can never work. */
  start(): Promise<void> {
    return notImplemented('MultiplexedWire.start', 1)
  }

  /** Sends one message of the session that the 16 bytes of `sessionId` name. */
  send(_sessionId: Uint8Array, _payload: Uint8Array): Promise<void> {
    return notImplemented('MultiplexedWire.send', 1)
  }

  /** The next message: the 16 bytes that name its session, then its content. */
  recv(): Promise<[sessionId: Uint8Array, payload: Uint8Array]> {
    return notImplemented('MultiplexedWire.recv', 1)
  }

  /** Closes the connection for good. */
  close(_code = 1000): Promise<void> {
    return notImplemented('MultiplexedWire.close', 1)
  }
}
