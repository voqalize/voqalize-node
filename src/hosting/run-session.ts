import type { Clock } from '../internal/clock.ts'
import { notImplemented } from '../internal/not-implemented.ts'
import type { Channel, SessionSocket } from './channel.ts'
import type { BrainFactory, Identity, RunSessionOptions } from './options.ts'

/**
 * Runs one call over a socket that your server accepted, and returns when the call is over and
 * `onSessionEnd` has finished. Rejects with `SessionRejected` when the token is not good: close the
 * socket with code 4000 then.
 *
 * ```ts
 * await runSession(socket, { brain: () => new Concierge(), sessionId, token, expectAgent })
 * ```
 *
 * Call it as soon as the socket is open, before any `await`, or the first message may be lost.
 * `attach` does all of this for a Node HTTP server.
 */
export function runSession(_socket: Channel | SessionSocket, _options: RunSessionOptions): Promise<void> {
  // One line: runSessionWith() with systemClock.
  return notImplemented('runSession', 1)
}

/** `runSession` with a clock, for the tests and the bench. `attach` goes through it too. @internal */
export function runSessionWith(
  _socket: Channel | SessionSocket,
  _options: RunSessionOptions,
  _internals: { readonly clock: Clock },
): Promise<void> {
  return notImplemented('runSessionWith', 1)
}

/**
 * The session loop, without a token check: runner, writer and reader over one socket. The caller
 * has checked the token. `runSessionWith` and the conformance kit's `BrainServer` call it. It never
 * closes the socket, except to drop a dead peer. @internal
 */
export function hostSession(
  _socket: Channel | SessionSocket,
  _options: {
    readonly brain: BrainFactory
    readonly sessionId: string
    readonly identity: Identity
    readonly queueSize?: number | undefined
    readonly clock: Clock
  },
): Promise<void> {
  return notImplemented('hostSession', 1)
}
