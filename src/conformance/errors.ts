/** The errors of the kit. A report says `name: message` of each, with the names and the words of Python's. */
import type { LinkEnd } from '../wire/transport.ts'

/** A brain did not do what every brain must. The message says what. */
export class ConformanceError extends Error {
  override readonly name = 'ConformanceError'
}

/** An error with the name that Python's has. @internal */
export function named(name: string, message: string, options?: ErrorOptions): Error {
  return Object.assign(new Error(message, options), { name })
}

/** What Python's `websockets` calls each code. */
const MEANINGS: Readonly<Record<number, string>> = {
  1000: 'OK',
  1001: 'going away',
  1002: 'protocol error',
  1003: 'unsupported data',
  1005: 'no status received [internal]',
  1007: 'invalid frame payload data',
  1008: 'policy violation',
  1009: 'message too big',
  1010: 'mandatory extension',
  1011: 'internal error',
  1012: 'service restart',
  1013: 'try again later',
  1014: 'bad gateway',
}

function closeText(code: number, reason: string): string {
  const meaning = code >= 3000 && code < 4000 ? 'registered' : code >= 4000 && code < 5000 ? 'private use' : (MEANINGS[code] ?? 'unknown')
  return `${code} (${meaning})${reason === '' ? '' : ` ${reason}`}`
}

/** The connection is closed. @internal */
export class ConnectionClosed extends Error {
  override readonly name: 'ConnectionClosedOK' | 'ConnectionClosedError'
  /** The code that the brain sent, or null when it was gone without one. */
  readonly code: number | null

  /** `closedHere`: this side was the first to close. */
  constructor({ code, reason, failure }: LinkEnd, closedHere: boolean) {
    // `ws` has this code for a connection that ended without the message that closes it.
    const received = code === 1006 ? null : closeText(code, reason)
    // The side that closes second repeats what the first one said.
    super(
      received === null
        ? `${closedHere ? 'sent 1000 (OK); no close frame received' : 'no close frame received or sent'}${failure === null ? '' : `: ${failure.message}`}`
        : closedHere ? `sent 1000 (OK); then received ${received}` : `received ${received}; then sent ${received}`,
    )
    this.name = code === 1000 || code === 1001 ? 'ConnectionClosedOK' : 'ConnectionClosedError'
    this.code = received === null ? null : code
  }
}
