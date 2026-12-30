import type { ActionValue } from '../actions.ts'
import { Brain } from '../brain.ts'
import {
  SpeechChunk,
  SpeechEnd,
  SpeechStart,
  type Finalize,
  type RTVIMessage,
  type Speech,
  type Turn,
  type UserIdle,
  type UserMessage,
} from '../events.ts'
import type { Clock, Timer } from '../internal/clock.ts'
import { systemClock } from '../internal/system-clock.ts'
import type { Session } from '../session.ts'
import { RTVIType } from '../wire/vocabulary.ts'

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
export function OpenPanel(fields: { readonly foo?: string | undefined } = {}): OpenPanel {
  const foo = fields.foo ?? 'bar'
  return { type: 'action', command: 'open_panel', payload: { foo }, foo }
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
export function ConformanceState(fields: {
  readonly messages: readonly RecordedMessage[]
  readonly appMessages: readonly RecordedAppMessage[]
  readonly cancelled: readonly RecordedCancel[]
}): ConformanceState {
  const { messages, appMessages, cancelled } = fields
  return {
    type: 'action',
    command: CONFORMANCE_STATE_ACTION,
    payload: { messages, app_messages: appMessages, cancelled },
    messages,
    appMessages,
    cancelled,
  }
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

/** The pauses in its answers. An interruption lands in the long one. */
const SHORT_PAUSE_MS = 50
const LONG_PAUSE_MS = 500

/** Python's `value or {}`: also 0, "", false and an empty list become an empty object. */
function orEmpty(value: unknown): unknown {
  const empty = value === undefined || value === null || value === false || value === 0 || value === ''
  return empty || (Array.isArray(value) && value.length === 0) ? {} : value
}

/** One piece of speech, said in one go. */
function* unit(text: string): Generator<Speech, void, void> {
  yield new SpeechStart()
  yield new SpeechChunk(text)
  yield new SpeechEnd()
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
  /** Times its pauses. Tests give it another. @internal */
  clock: Clock = systemClock

  /** Says `GREETING_TEXT`. */
  override greet(_session: Session): string {
    return GREETING_TEXT
  }

  /** Does what the caller says. */
  override async *onUserMessage(
    session: Session,
    msg: UserMessage,
    turn: Turn,
  ): AsyncGenerator<Speech, void, void> {
    const { text } = msg
    this.messages.push({ role: 'user', content: text })

    if (text.startsWith(SAY_PREFIX)) {
      yield* unit(text.slice(SAY_PREFIX.length))
    } else if (text === TWO) {
      yield* unit(TWO_FIRST)
      yield* unit(TWO_SECOND)
    } else if (text === COUNT_SLOWLY) {
      yield new SpeechStart()
      yield new SpeechChunk('one. ')
      await this.#pause(SHORT_PAUSE_MS, turn)
      yield new SpeechChunk('two. ')
      await this.#pause(SHORT_PAUSE_MS, turn)
      yield new SpeechChunk('three. ')
      await this.#pause(LONG_PAUSE_MS, turn)
      yield new SpeechChunk(BARGE_SENTINEL)
      yield new SpeechEnd()
    } else if (text.startsWith(STORY_PREFIX)) {
      yield new SpeechStart()
      yield new SpeechChunk(storyOpening(text.slice(STORY_PREFIX.length)))
      await this.#pause(LONG_PAUSE_MS, turn)
      yield new SpeechChunk(`${STORY_TAIL}${BARGE_SENTINEL}`)
      yield new SpeechEnd()
    } else if (text.startsWith(CANCEL_PREFIX)) {
      const start = new SpeechStart()
      yield start
      yield new SpeechChunk(CANCEL_OPENING)
      yield new SpeechChunk(`${text.slice(CANCEL_PREFIX.length)}. `)
      const fin = await session.cancelSpeech(start.speechId, { signal: turn.signal })
      this.cancelled.push({ speech_id: fin.speechId, heard: fin.heard, generated: fin.generated })
      // As a model that has not noticed yet. The SDK drops both, because this speech is closed.
      yield new SpeechChunk(BARGE_SENTINEL)
      yield new SpeechEnd()
      yield* unit(CANCEL_CORRECTION)
    } else if (text.startsWith(SILENT_PREFIX)) {
      yield new SpeechStart()
      await this.#pause(LONG_PAUSE_MS, turn)
      yield new SpeechChunk(`delayed ${text.slice(SILENT_PREFIX.length)}`)
      yield new SpeechEnd()
    } else if (text === RAISE) {
      throw new ReferenceBrainFault('deliberate fault before any speech')
    } else if (text.startsWith(SPEAK_RAISE_PREFIX)) {
      yield* unit(text.slice(SPEAK_RAISE_PREFIX.length))
      throw new ReferenceBrainFault('deliberate fault after speaking')
    } else if (text.startsWith(DO_PREFIX)) {
      yield* unit('on it')
      session.dispatch(OpenPanel())
    } else {
      yield* unit(`you said ${text}`)
    }
  }

  /** Says `IDLE_NUDGE` and the level. */
  override async *onUserIdle(
    _session: Session,
    idle: UserIdle,
    _turn: Turn,
  ): AsyncGenerator<Speech, void, void> {
    yield* unit(`${IDLE_NUDGE} ${idle.level}`)
  }

  /** Records the message, or answers `CONFORMANCE_DUMP_EVENT`. */
  override onRtvi(session: Session, msg: RTVIMessage): void {
    const { data } = msg
    if (msg.type !== RTVIType.CLIENT_MESSAGE) return
    if (typeof data !== 'object' || data === null || Array.isArray(data)) return
    const { t: name = null, d } = data as { readonly t?: unknown; readonly d?: unknown }
    if (name === CONFORMANCE_DUMP_EVENT) {
      const { messages, app_messages: appMessages, cancelled } = conformanceState(this)
      session.dispatch(ConformanceState({ messages, appMessages, cancelled }))
      return
    }
    this.appMessages.push({ name, data: orEmpty(d) })
  }

  /** Records what was heard, when anything was. */
  override onFinalize(_session: Session, fin: Finalize): void {
    if (fin.heard !== '') this.messages.push({ role: 'assistant', content: fin.heard })
  }

  /** Waits, but no longer than the turn lasts, and leaves no timer behind. */
  async #pause(ms: number, turn: Turn): Promise<void> {
    let timer: Timer | undefined
    try {
      await turn.race(
        new Promise<void>((resolve) => {
          timer = this.clock.setTimer(resolve, ms)
        }),
      )
    } finally {
      timer?.cancel()
    }
  }
}
