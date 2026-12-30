import type { Clock } from '../internal/clock.ts'
import { notImplemented } from '../internal/not-implemented.ts'

/** What the token of a connection says it is for (its `aud`). */
export const BRAIN_AUDIENCE = 'brain'

/**
 * Checks the token of a connection. Returns what the token says, or null when it is missing,
 * forged, expired or for another session. With `allowUnverified` it checks nothing and returns an
 * empty object.
 *
 * `runSession` and `attach` do this for you, and check the agent too. After calling this yourself,
 * compare `agent_id` with your agent's id: a token for someone else's agent is valid as well.
 */
export function verifyToken(
  _token: string | null | undefined,
  _sessionId: string,
  _options: { readonly publicKeys: readonly string[]; readonly allowUnverified: boolean },
): Record<string, unknown> | null {
  // One line: verifyTokenAt() with systemClock.
  return notImplemented('verifyToken', 1)
}

/** The same with a clock. The caller checks the agent. @internal */
export function verifyTokenAt(
  _token: string | null | undefined,
  _sessionId: string,
  _options: { readonly publicKeys: readonly string[]; readonly allowUnverified: boolean },
  _clock: Clock,
): Record<string, unknown> | null {
  return notImplemented('verifyTokenAt', 1)
}

/** The first 16 hex digits of the SHA-256 of a key: the `kid` that Voqalize puts in its tokens. @internal */
export function keyId(_publicPem: string): string {
  return notImplemented('keyId', 1)
}

/**
 * The 16 bytes that name a session on a shared connection: the UUID itself, or one made from an id
 * that is not a UUID, as Python makes it. @internal
 */
export function sessionIdBytes(_sessionId: string): Uint8Array {
  return notImplemented('sessionIdBytes', 1)
}
