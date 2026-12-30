import type { Connection } from '../internal/connection.ts'
import { notImplemented } from '../internal/not-implemented.ts'
import type { Channel, SessionSocket } from './channel.ts'

/** The `Connection` over a `ws` socket or a `Channel`. A `Channel` has `recv`; a socket has not. */
export function connect(_socket: Channel | SessionSocket): Connection {
  return notImplemented('connect', 1)
}
