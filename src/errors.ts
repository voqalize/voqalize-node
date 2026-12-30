import type { Capability, ErrorCode } from './wire/vocabulary.ts'

/**
 * Your brain broke a rule of the call: it yielded speech outside a start and an end, or sent
 * something the call cannot carry. The message says what to change.
 */
export class WireError extends Error {
  override readonly name = 'WireError'
}

/**
 * Voqalize refused a request, such as a voice it does not have. The call goes on with the settings
 * it had. Read `code` to decide what to do, and `detail` for the reason in words.
 */
export class RequestRejected extends Error {
  override readonly name = 'RequestRejected'
  /** What was asked for, by its name on the wire, such as `'configure'`. */
  readonly op: string
  /** Voqalize's reason, in words. */
  readonly detail: string
  /** The kind of refusal, or null when Voqalize did not name one. */
  readonly code: ErrorCode | null

  constructor(op: string, detail: string, code: ErrorCode | null = null) {
    super(`${op} rejected: ${detail}`)
    this.op = op
    this.detail = detail
    this.code = code
  }
}

/**
 * The Voqalize serving this call is too old for what you asked. Check the matching `session.can…`
 * property first.
 */
export class Unsupported extends Error {
  override readonly name = 'Unsupported'
  /** What was asked for, by its name on the wire, such as `'cancel_speech'`. */
  readonly op: string
  /** What this Voqalize did not say it can do. */
  readonly capability: Capability

  constructor(op: string, capability: Capability) {
    super(
      `${op}: the Voqalize serving this session does not support it (it did not advertise ` +
        `'${capability}'). Check the matching session.can_* property before calling.`,
    )
    this.op = op
    this.capability = capability
  }
}

/** A configuration that Voqalize would refuse, refused here so that it costs no turn to find out. */
export class ConfigError extends Error {
  override readonly name = 'ConfigError'
}

/**
 * The connection did not prove that it comes from Voqalize for the agent you expect: the token is
 * missing, wrong or expired, or is for another agent. Close the socket with code 4000.
 */
export class SessionRejected extends Error {
  override readonly name = 'SessionRejected'
}

/** Voqalize did not answer a request in time. */
export class TimeoutError extends Error {
  override readonly name = 'TimeoutError'
}
