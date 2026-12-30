import type { Clock } from '../internal/clock.ts'
import { notImplemented } from '../internal/not-implemented.ts'
import type { BrainFactory, ServeOptions } from './options.ts'

/**
 * Runs your brain without a public address: it connects to Voqalize, and every call of your agent
 * arrives on that one connection. It connects again when the connection drops.
 *
 * ```ts
 * await serve(() => new Concierge(), { apiKey, version: '1.4.0', cortexUrl, signal })
 * ```
 *
 * Pass `authorizationProvider` in place of `apiKey` to sign in with a token that expires.
 *
 * It returns when `signal` aborts, and rejects with `PermanentClose` when connecting again cannot
 * help, such as a refused key.
 */
export function serve(_brain: BrainFactory, _options: ServeOptions): Promise<void> {
  // One line: serveWith() with systemClock and Math.random.
  return notImplemented('serve', 1)
}

/** `serve` with a clock and a dice, for the tests. @internal */
export function serveWith(
  _brain: BrainFactory,
  _options: ServeOptions,
  _internals: { readonly clock: Clock; readonly random: () => number },
): Promise<void> {
  return notImplemented('serveWith', 1)
}
