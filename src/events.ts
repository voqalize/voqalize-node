import type { ErrorCode, RTVIType } from './wire/vocabulary.ts'

/**
 * Begins one piece of speech: words that belong together, such as an answer. Yield it, then any
 * number of `SpeechChunk`, then a `SpeechEnd`. A turn may hold several, one after another.
 */
export class SpeechStart {
  /** Says which part of speech this is. */
  readonly type = 'speechStart'
  /**
   * The id of this piece of speech, for `session.cancelSpeech()` and to match `onFinalize`. The
   * SDK writes it: null until the line after your `yield` runs.
   */
  readonly speechId: number | null = null
}

/** Some words to say, inside a piece of speech. Yield them as your model writes them. */
export class SpeechChunk {
  /** Says which part of speech this is. */
  readonly type = 'speechChunk'
  /** The words. They are joined as they are, so keep the spaces. */
  readonly text: string

  constructor(text: string) {
    this.text = text
  }
}

/** Ends the piece of speech that is open. */
export class SpeechEnd {
  /** Says which part of speech this is. */
  readonly type = 'speechEnd'
}

/** What a speaking callback yields. */
export type Speech = SpeechStart | SpeechChunk | SpeechEnd

/**
 * What a speaking callback may return: speech, usually from an `async *` method, or nothing when
 * it does not speak, such as an `async` method that only ends the call.
 */
export type Speaking = AsyncIterable<Speech> | Promise<void> | void

/**
 * The turn that a speaking callback answers. When the caller talks over it, or hangs up, the turn
 * is cut: nothing more of it is spoken, and `signal` aborts.
 */
export interface Turn {
  /**
   * Aborts when the turn is cut, and also when it has ended by itself. Pass it to your model, to
   * `fetch`, to every request of this turn. Do not pass it to work that must go on after the turn,
   * such as saving a record with `session.background`: it would be stopped as soon as you finish
   * speaking. Give that work a signal of its own, or none.
   *
   * A listener that throws, or an async one that rejects, is logged and does no harm. That holds for
   * this signal only. A listener on a signal that you derive from it, with `AbortSignal.any`, is
   * yours to guard: if it throws, Node ends the process.
   */
  readonly signal: AbortSignal
  /**
   * Waits for work that takes no signal, but no longer than the turn lasts: rejects with an
   * `AbortError` when the turn is cut. The work itself goes on; only the waiting stops.
   */
  race<T>(work: PromiseLike<T>): Promise<T>
}

/** What the caller said. */
export interface UserMessage {
  /** The words, as recognized. */
  readonly text: string
  /** The language they were heard in, as a tag such as `'hi'`. Empty when it is not known. */
  readonly language: string
}

/** The caller has said nothing for a while. */
export interface UserIdle {
  /** 1 the first time, then one more each time in a row that they stay quiet. */
  readonly level: number
  /** How long the silence has lasted. */
  readonly idleMs: number
}

/** One message from the app. */
export interface RTVIMessage {
  /** The kind of message, by its RTVI name. */
  readonly type: RTVIType
  /** Its content: any JSON value, or null. */
  readonly data: unknown
  /** The app's id for a request. Send it back with the answer. Null when there is none. */
  readonly id: string | null
}

/**
 * What the caller actually heard of one piece of speech. It comes once it has played, which may be
 * long after the callback that spoke it returned. Keep `heard` in your history, not `generated`:
 * when the caller talks over the agent, the two differ.
 */
export class Finalize {
  /** The piece of speech this is about: the `speechId` of its `SpeechStart`. */
  readonly speechId: number
  /** What was played. Always the beginning of `generated`. */
  readonly heard: string
  /** All the text you sent for it. */
  readonly generated: string

  constructor(fields: { readonly speechId: number; readonly heard: string; readonly generated: string }) {
    this.speechId = fields.speechId
    this.heard = fields.heard
    this.generated = fields.generated
  }

  /** True when it was cut short, by the caller or by `session.cancelSpeech()`. */
  get interrupted(): boolean {
    return this.heard !== this.generated
  }
}

/** Something went wrong in the call outside your brain, such as messages dropped under load. */
export interface ErrorSignal {
  /** The kind of error. */
  readonly code: ErrorCode
  /** What happened, in words. */
  readonly message: string
  /** Whether the call is over. */
  readonly fatal: boolean
}

/**
 * One piece of work your brain did for a turn, for `session.reportStep()`: a model request, a
 * tool, a database query. It is shown in the record of the call. Never put content in it: no
 * prompt, no arguments, no result.
 */
export interface TurnStep {
  /** The sort of work: `'model'`, `'tool'`, or your own word, such as `'database'`. */
  readonly kind: string
  /** Which one: the model, the tool, the table. */
  readonly name: string
  /** How long it took. */
  readonly durationMs: number
  /** The company that bills for the counts. Leave it out for your own work. */
  readonly provider?: string | undefined
  /** When it began, counted from the start of the turn. Left out: it ended just now. */
  readonly startMs?: number | null | undefined
  /** How long until its first output. */
  readonly firstOutputMs?: number | null | undefined
  /**
   * How much of what, by name. For a model: `input_tokens`, `cached_input_tokens`,
   * `cache_write_tokens`, `output_tokens`, `reasoning_tokens`. Leave out what you do not know.
   */
  readonly counts?: Readonly<Record<string, number>> | undefined
}
