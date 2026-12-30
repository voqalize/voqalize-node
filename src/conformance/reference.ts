import type { ActionValue } from '../actions.ts'
import { Brain } from '../brain.ts'
import type {
  Finalize,
  RTVIMessage,
  Speech,
  Turn,
  UserIdle,
  UserMessage,
} from '../events.ts'
import { notImplemented } from '../internal/not-implemented.ts'
import type { Session } from '../session.ts'

/** The message with which a run asks the reference brain what it has recorded. */
export const CONFORMANCE_DUMP_EVENT = '__voqal.conformance.dump'
/** The action with which the reference brain answers. */
export const CONFORMANCE_STATE_ACTION = '__voqal.conformance.state'

/** What the reference brain says first. */
export const GREETING_TEXT = 'hello'
/** `say banana`: says "banana". */
export const SAY_PREFIX = 'say '
/** Two pieces of speech in one turn: `TWO_FIRST`, then `TWO_SECOND`. */
export const TWO = 'two'
/** The first of the two. */
export const TWO_FIRST = 'first'
/** The second of the two. */
export const TWO_SECOND = 'second'
/** A slow answer in several chunks, long enough to talk over. */
export const COUNT_SLOWLY = 'count slowly'
/** `do open_panel`: speaks, then sends `OpenPanel` to the app. */
export const DO_PREFIX = 'do '
/** Throws before it says a word. */
export const RAISE = 'raise'
/** `speak then raise ok`: says "ok", then throws. */
export const SPEAK_RAISE_PREFIX = 'speak then raise '
/** `tell me beanstalk`: a long story about "beanstalk". */
export const STORY_PREFIX = 'tell me '
/** How a story begins. See `storyOpening`. */
export const STORY_OPENING = 'Once upon a time, the story of '
/** How a story ends, after a pause. An interruption lands before it. */
export const STORY_TAIL = 'unfolds to its conclusion. '
/** `cancel after secret`: says "secret", takes it back, and says `CANCEL_CORRECTION`. */
export const CANCEL_PREFIX = 'cancel after '
/** What it says before the text that it takes back. */
export const CANCEL_OPENING = 'Here is a hint: '
/** What it says instead. */
export const CANCEL_CORRECTION = 'Let me put that differently.'
/** `wait then ok`: opens its speech, stays silent for a while, then speaks. */
export const SILENT_PREFIX = 'wait then '
/** What it says to a quiet caller, with the level after it. */
export const IDLE_NUDGE = 'still there'
/** The words after a pause that an interruption must cut. Hearing them is a failure. */
export const BARGE_SENTINEL = 'NEVER_HEARD_AFTER_BARGE_IN'

/** What the reference brain throws when it is told to fail. */
export class ReferenceBrainFault extends Error {
  override readonly name = 'ReferenceBrainFault'
}

/** The one action that `do ` sends. */
export interface OpenPanel extends ActionValue {
  readonly foo: string
}

/** Makes one. `foo` is `'bar'` by default. */
export function OpenPanel(_fields: { readonly foo?: string | undefined } = {}): OpenPanel {
  return notImplemented('OpenPanel', 1)
}

/** One line of the conversation as the reference brain recorded it. */
export interface RecordedMessage {
  readonly role: 'user' | 'assistant'
  /** What the caller said, or what they heard. */
  readonly content: string
}

/** One message of the app as the reference brain received it. */
export interface RecordedAppMessage {
  readonly name: unknown
  readonly data: unknown
}

/** What one `session.cancelSpeech` returned. */
export interface RecordedCancel {
  readonly speech_id: number
  readonly heard: string
  readonly generated: string
}

/** What `conformanceState` gives, and what `ConformanceState` carries to the driver. */
export interface ConformanceStatePayload {
  messages: RecordedMessage[]
  app_messages: RecordedAppMessage[]
  cancelled: RecordedCancel[]
}

/** The action that carries what the reference brain recorded. */
export interface ConformanceState extends ActionValue {
  readonly messages: readonly RecordedMessage[]
  readonly appMessages: readonly RecordedAppMessage[]
  readonly cancelled: readonly RecordedCancel[]
}

/** Makes one. */
export function ConformanceState(_fields: {
  readonly messages: readonly RecordedMessage[]
  readonly appMessages: readonly RecordedAppMessage[]
  readonly cancelled: readonly RecordedCancel[]
}): ConformanceState {
  return notImplemented('ConformanceState', 1)
}

/** What the caller must have heard of a story about this topic that they interrupted. */
export function storyOpening(topic: string): string {
  return `${STORY_OPENING}${topic}. `
}

/** What this brain has recorded, as `ConformanceState` sends it. */
export function conformanceState(brain: ConformanceBrain): ConformanceStatePayload {
  return {
    messages: [...brain.messages],
    app_messages: [...brain.appMessages],
    cancelled: [...brain.cancelled],
  }
}

/**
 * A brain that does exactly what the caller says, such as `say banana`, and tells what it has
 * recorded. The conformance kit is tested against it. A brain of yours needs none of this.
 */
export class ConformanceBrain extends Brain {
  /** The conversation: what the caller said, and what they heard. */
  readonly messages: RecordedMessage[] = []
  /** The app's messages. */
  readonly appMessages: RecordedAppMessage[] = []
  /** What each `session.cancelSpeech` returned. */
  readonly cancelled: RecordedCancel[] = []

  /** Says `GREETING_TEXT`. */
  override greet(_session: Session): string {
    return GREETING_TEXT
  }

  /** Does what the caller says. */
  override onUserMessage(
    _session: Session,
    _msg: UserMessage,
    _turn: Turn,
  ): AsyncGenerator<Speech, void, void> {
    return notImplemented('ConformanceBrain.onUserMessage', 1)
  }

  /** Says `IDLE_NUDGE` and the level. */
  override onUserIdle(
    _session: Session,
    _idle: UserIdle,
    _turn: Turn,
  ): AsyncGenerator<Speech, void, void> {
    return notImplemented('ConformanceBrain.onUserIdle', 1)
  }

  /** Records the message, or answers `CONFORMANCE_DUMP_EVENT`. */
  override onRtvi(_session: Session, _msg: RTVIMessage): void {
    notImplemented('ConformanceBrain.onRtvi', 1)
  }

  /** Records what was heard, when anything was. */
  override onFinalize(_session: Session, fin: Finalize): void {
    if (fin.heard !== '') this.messages.push({ role: 'assistant', content: fin.heard })
  }
}
