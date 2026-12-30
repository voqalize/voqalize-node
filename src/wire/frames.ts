/**
 * The messages of the wire, one class each. They hold data only, and every field has a value: what
 * the other side left out is null, never undefined. Tell them apart by `frame`. Ids and counts are
 * bigint, because the wire carries whole numbers that a number would round.
 */
import type { Config } from './config.ts'
import { ErrorCode, RTVIType, type Capability } from './vocabulary.ts'

/** The version of the wire that this SDK speaks. */
export const WIRE_VERSION = 3

/** The first message of a call: who it is and what the app passed. */
export class SessionStartFrame {
  /** Says which frame this is. */
  readonly frame = 'SessionStartFrame'
  /** The call's id. */
  readonly sessionId: string
  /** The turn that the greeting answers. */
  readonly turnId: bigint
  /** What the app passed when it started the call, parsed. */
  readonly init: unknown
  /** The text of `init` as it arrived. Empty on a frame you made; it is never sent. */
  readonly initJson: string
  /** The version of the wire the sender speaks. */
  readonly wireVersion: number
  /** What this Voqalize can do. */
  readonly capabilities: ReadonlySet<Capability>

  constructor(
    fields: {
      readonly sessionId?: string | undefined
      readonly turnId?: bigint | undefined
      readonly init?: unknown
      readonly initJson?: string | undefined
      readonly wireVersion?: number | undefined
      readonly capabilities?: ReadonlySet<Capability> | undefined
    } = {},
  ) {
    this.sessionId = fields.sessionId ?? ''
    this.turnId = fields.turnId ?? 0n
    this.init = fields.init === undefined ? {} : fields.init
    this.initJson = fields.initJson ?? ''
    this.wireVersion = fields.wireVersion ?? WIRE_VERSION
    this.capabilities = fields.capabilities ?? new Set()
  }
}

/** The caller said something. */
export class UserMessageFrame {
  /** Says which frame this is. */
  readonly frame = 'UserMessageFrame'
  /** The turn this opens. */
  readonly turnId: bigint
  /** The words, as recognized. */
  readonly text: string
  /** The language it was heard in, as a tag, or empty. */
  readonly language: string

  constructor(
    fields: {
      readonly turnId?: bigint | undefined
      readonly text?: string | undefined
      readonly language?: string | undefined
    } = {},
  ) {
    this.turnId = fields.turnId ?? 0n
    this.text = fields.text ?? ''
    this.language = fields.language ?? ''
  }
}

/** The caller has gone quiet. */
export class UserIdleFrame {
  /** Says which frame this is. */
  readonly frame = 'UserIdleFrame'
  /** The turn this opens. */
  readonly turnId: bigint
  /** 1 the first time, then one more each time in a row. */
  readonly level: number
  /** How long the silence has lasted. */
  readonly idleMs: number

  constructor(
    fields: {
      readonly turnId?: bigint | undefined
      readonly level?: number | undefined
      readonly idleMs?: number | undefined
    } = {},
  ) {
    this.turnId = fields.turnId ?? 0n
    this.level = fields.level ?? 1
    this.idleMs = fields.idleMs ?? 0
  }
}

/** The caller talked over the agent. Every turn up to `throughTurn` is over. */
export class InterruptionFrame {
  /** Says which frame this is. */
  readonly frame = 'InterruptionFrame'
  /** The last turn that is cut. */
  readonly throughTurn: bigint

  constructor(fields: { readonly throughTurn?: bigint | undefined } = {}) {
    this.throughTurn = fields.throughTurn ?? 0n
  }
}

/** What the caller heard of one piece of speech. */
export class FinalizeFrame {
  /** Says which frame this is. */
  readonly frame = 'FinalizeFrame'
  /** The speech this is about. */
  readonly speechId: bigint
  /** The part that was played. */
  readonly heardText: string

  constructor(
    fields: {
      readonly speechId?: bigint | undefined
      readonly heardText?: string | undefined
    } = {},
  ) {
    this.speechId = fields.speechId ?? 0n
    this.heardText = fields.heardText ?? ''
  }
}

/** The brain begins to speak. */
export class SpeechStartFrame {
  /** Says which frame this is. */
  readonly frame = 'SpeechStartFrame'
  /** The id of this piece of speech, new in the call. */
  readonly speechId: bigint
  /** The turn it answers. */
  readonly turnId: bigint

  constructor(fields: { readonly speechId?: bigint | undefined; readonly turnId?: bigint | undefined } = {}) {
    this.speechId = fields.speechId ?? 0n
    this.turnId = fields.turnId ?? 0n
  }
}

/** Some of the words to say. */
export class SpeechChunkFrame {
  /** Says which frame this is. */
  readonly frame = 'SpeechChunkFrame'
  /** The speech it belongs to. */
  readonly speechId: bigint
  /** The words. */
  readonly text: string

  constructor(fields: { readonly speechId?: bigint | undefined; readonly text?: string | undefined } = {}) {
    this.speechId = fields.speechId ?? 0n
    this.text = fields.text ?? ''
  }
}

/** The end of one piece of speech. */
export class SpeechEndFrame {
  /** Says which frame this is. */
  readonly frame = 'SpeechEndFrame'
  /** The speech that is complete. */
  readonly speechId: bigint

  constructor(fields: { readonly speechId?: bigint | undefined } = {}) {
    this.speechId = fields.speechId ?? 0n
  }
}

/** The brain takes back a piece of speech. */
export class SpeechCancelFrame {
  /** Says which frame this is. */
  readonly frame = 'SpeechCancelFrame'
  /** The speech to stop. */
  readonly speechId: bigint

  constructor(fields: { readonly speechId?: bigint | undefined } = {}) {
    this.speechId = fields.speechId ?? 0n
  }
}

/** The brain reports one piece of work it did for a turn. */
export class TurnStepFrame {
  /** Says which frame this is. */
  readonly frame = 'TurnStepFrame'
  /** The turn it was for. */
  readonly turnId: bigint
  /** The sort of work: `'model'`, `'tool'`, or your own word. */
  readonly kind: string
  /** Which model, tool or table. */
  readonly name: string
  /** The company that bills for it, or empty. */
  readonly provider: string
  /** When it began, counted from the start of the turn. */
  readonly startMs: number
  /** How long it took. */
  readonly durationMs: number
  /** How long until its first output, or null. */
  readonly firstOutputMs: number | null
  /** How much of what, by name, such as `input_tokens`. */
  readonly counts: Readonly<Record<string, bigint>>

  constructor(
    fields: {
      readonly turnId?: bigint | undefined
      readonly kind?: string | undefined
      readonly name?: string | undefined
      readonly provider?: string | undefined
      readonly startMs?: number | undefined
      readonly durationMs?: number | undefined
      readonly firstOutputMs?: number | null | undefined
      readonly counts?: Readonly<Record<string, bigint>> | undefined
    } = {},
  ) {
    this.turnId = fields.turnId ?? 0n
    this.kind = fields.kind ?? ''
    this.name = fields.name ?? ''
    this.provider = fields.provider ?? ''
    this.startMs = fields.startMs ?? 0
    this.durationMs = fields.durationMs ?? 0
    this.firstOutputMs = fields.firstOutputMs ?? null
    this.counts = fields.counts ?? {}
  }
}

/** The brain asks to change the call's settings. */
export class ConfigureFrame {
  /** Says which frame this is. */
  readonly frame = 'ConfigureFrame'
  /** The id that the answer names. */
  readonly requestId: bigint
  /** What to change. */
  readonly config: Config

  constructor(fields: { readonly requestId?: bigint | undefined; readonly config?: Config | undefined } = {}) {
    this.requestId = fields.requestId ?? 0n
    this.config = fields.config ?? {}
  }
}

/** Voqalize's answer to a request. */
export class ResponseFrame {
  /** Says which frame this is. */
  readonly frame = 'ResponseFrame'
  /** The request it answers. */
  readonly requestId: bigint
  /** Whether Voqalize did it. */
  readonly accepted: boolean
  /** Why not, in words. Empty when accepted. */
  readonly detail: string
  /** The kind of refusal, or null. */
  readonly code: ErrorCode | null

  constructor(
    fields: {
      readonly requestId?: bigint | undefined
      readonly accepted?: boolean | undefined
      readonly detail?: string | undefined
      readonly code?: ErrorCode | null | undefined
    } = {},
  ) {
    this.requestId = fields.requestId ?? 0n
    this.accepted = fields.accepted ?? true
    this.detail = fields.detail ?? ''
    this.code = fields.code ?? null
  }
}

/** One message between the app and the brain, passed on as it is. */
export class RTVIFrame {
  /** Says which frame this is. */
  readonly frame = 'RTVIFrame'
  /** The kind of message. */
  readonly type: RTVIType
  /** Its content: any JSON value. */
  readonly data: unknown
  /** The app's own id for a request and its answer, or null. */
  readonly id: string | null
  /** The turn it goes with, for traces only, or null. */
  readonly turnId: bigint | null

  constructor(
    fields: {
      readonly type?: RTVIType | undefined
      readonly data?: unknown
      readonly id?: string | null | undefined
      readonly turnId?: bigint | null | undefined
    } = {},
  ) {
    this.type = fields.type ?? RTVIType.SERVER_MESSAGE
    this.data = fields.data ?? null
    this.id = fields.id ?? null
    this.turnId = fields.turnId ?? null
  }
}

/** The end of the call, after everything already sent. */
export class EndFrame {
  /** Says which frame this is. */
  readonly frame = 'EndFrame'
}

/** The end of the call, at once. */
export class CancelFrame {
  /** Says which frame this is. */
  readonly frame = 'CancelFrame'
  /** Why, or null. */
  readonly reason: string | null

  constructor(fields: { readonly reason?: string | null | undefined } = {}) {
    this.reason = fields.reason ?? null
  }
}

/** Something went wrong on the other side. */
export class ErrorFrame {
  /** Says which frame this is. */
  readonly frame = 'ErrorFrame'
  /** The kind of error. */
  readonly code: ErrorCode
  /** What happened, in words. */
  readonly message: string
  /** Whether the call is over. */
  readonly fatal: boolean

  constructor(
    fields: {
      readonly code?: ErrorCode | undefined
      readonly message?: string | undefined
      readonly fatal?: boolean | undefined
    } = {},
  ) {
    this.code = fields.code ?? ErrorCode.INTERNAL
    this.message = fields.message ?? ''
    this.fatal = fields.fatal ?? false
  }
}

/** The frame that carries a request. Each has a `requestId`, and one `ResponseFrame` answers it. */
export type ConfigureRequest = ConfigureFrame

/** Any message of the wire. Switch on `frame` to tell them apart. */
export type Frame =
  | SessionStartFrame
  | UserMessageFrame
  | UserIdleFrame
  | InterruptionFrame
  | FinalizeFrame
  | SpeechStartFrame
  | SpeechChunkFrame
  | SpeechEndFrame
  | SpeechCancelFrame
  | TurnStepFrame
  | ConfigureFrame
  | ResponseFrame
  | RTVIFrame
  | EndFrame
  | CancelFrame
  | ErrorFrame

/** Goes ahead of queued frames: control of the session, which has no order with what it overtakes. @internal */
export function isPriority(frame: Frame): boolean {
  return frame.frame === 'SessionStartFrame' || frame.frame === 'InterruptionFrame' || frame.frame === 'CancelFrame'
}

/** May be dropped when a queue is full: only the two flows without a bound. @internal */
export function isDroppable(frame: Frame): boolean {
  return frame.frame === 'SpeechChunkFrame' || frame.frame === 'RTVIFrame'
}
