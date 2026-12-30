import { pyRepr } from '../internal/py-repr.ts'

/** The bytes are not a message of the wire, or hold a value the wire does not allow. */
export class MalformedFrameError extends Error {
  override readonly name = 'MalformedFrameError'
}

/** The value given to the serializer is not a frame it knows. */
export class UnsupportedFrameError extends Error {
  override readonly name = 'UnsupportedFrameError'
}

/** The connection was closed on this side, so nothing more can be sent or received on it. */
export class WireClosed extends Error {
  override readonly name = 'WireClosed'
}

/** The other side closed the connection for good. Connecting again would not help. */
export class PermanentClose extends Error {
  override readonly name: string = 'PermanentClose'
  /** The close code, or the HTTP status when the connection was refused before it opened. */
  readonly code: number
  /** The other side's reason, or empty. */
  readonly reason: string

  constructor(code: number, reason = '', message?: string) {
    super(message ?? `wire permanently closed: code=${code} reason=${pyRepr(reason)}`)
    this.code = code
    this.reason = reason
  }
}

/** The API key was refused: it is missing, revoked, or not a secret key for this agent. */
export class AuthRejected extends PermanentClose {
  override readonly name = 'AuthRejected'
  /** The HTTP status: 401 or 403. */
  readonly status: number

  constructor(status: number, reason = '') {
    super(
      status,
      reason,
      `Cortex refused the connection: HTTP ${status}. The API key is missing, revoked, or is not ` +
        `an sk_ secret key for this agent — check VOQAL_API_KEY against the key shown in the console.`,
    )
    this.status = status
  }
}
