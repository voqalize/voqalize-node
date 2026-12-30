import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import type { Clock } from '../internal/clock.ts'
import { notImplemented } from '../internal/not-implemented.ts'
import type { AttachOptions } from './options.ts'

/**
 * Runs your brain on your own HTTP server: `node:http`, or the server under Express, Fastify or
 * Hono. It answers WebSocket connections on `path` and leaves everything else to your app.
 *
 * ```ts
 * attach(app.listen(8080), { path: '/brain', brain: () => new Concierge(), expectAgent })
 * ```
 *
 * It checks the token of every connection. Nothing to wait for: calls run until they end.
 */
export function attach(
  _server: {
    on(event: 'upgrade', listener: (request: IncomingMessage, socket: Duplex, head: Buffer) => void): unknown
  },
  _options: AttachOptions,
): void {
  // One line: attachWith() with systemClock.
  notImplemented('attach', 1)
}

/** `attach` with a clock, for the tests. @internal */
export function attachWith(
  _server: {
    on(event: 'upgrade', listener: (request: IncomingMessage, socket: Duplex, head: Buffer) => void): unknown
  },
  _options: AttachOptions,
  _internals: { readonly clock: Clock },
): void {
  notImplemented('attachWith', 1)
}
