/** Something the Voqalize serving a call says it can do. Read them on `session.capabilities`. */
export const Capability = {
  /** The brain can take back speech it already sent: `session.cancelSpeech()`. */
  SPEECH_CANCEL: 'speech_cancel',
  /** A voice, model or language can be named with a string. */
  STRING_CONFIG: 'string_config',
  /** The brain can report the work it did for a turn: `session.reportStep()`. */
  TURN_STEPS: 'turn_steps',
  /** The call can survive the brain's socket dropping: `redial` in a `Config`. */
  REDIAL: 'redial',
  /** Voqalize can say a line when the brain is slow, and the brain can set it: `late` in a `Config`. */
  LATE: 'late',
} as const
export type Capability = (typeof Capability)[keyof typeof Capability]

/**
 * The messages between the app and the brain, by their RTVI name. The first five go from the brain
 * to the app; the others come from the app.
 */
export const RTVIType = {
  SERVER_MESSAGE: 'server-message',
  SERVER_RESPONSE: 'server-response',
  ERROR_RESPONSE: 'error-response',
  UI_COMMAND: 'ui-command',
  UI_JOB_GROUP: 'ui-job-group',
  CLIENT_MESSAGE: 'client-message',
  SEND_TEXT: 'send-text',
  UI_EVENT: 'ui-event',
  UI_SNAPSHOT: 'ui-snapshot',
  UI_CANCEL_JOB_GROUP: 'ui-cancel-job-group',
} as const
export type RTVIType = (typeof RTVIType)[keyof typeof RTVIType]

/** The kind of an error or of a refused request. */
export const ErrorCode = {
  /** One side sent something the other cannot make sense of. */
  PROTOCOL: 'protocol',
  /** The two sides speak different versions of the wire. */
  WIRE_VERSION: 'wire_version',
  /** The other side will not do this. */
  REJECTED: 'rejected',
  /** Messages came faster than they were handled, and some were dropped. */
  OVERLOAD: 'overload',
  /** Something failed that is not the other side's fault. */
  INTERNAL: 'internal',
  /** No such voice. */
  UNSUPPORTED_VOICE: 'unsupported_voice',
  /** The voice or the recognizer does not have this language. */
  UNSUPPORTED_LANGUAGE: 'unsupported_language',
  /** The request makes no sense as written, such as a value out of range. */
  INVALID_REQUEST: 'invalid_request',
  /** No such recognizer model. */
  UNSUPPORTED_MODEL: 'unsupported_model',
  /** This Voqalize does not know a field the request named. */
  UNSUPPORTED_FIELD: 'unsupported_field',
  /** A kind that this version of the SDK has no name for. */
  UNKNOWN: 'unknown',
} as const
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode]
