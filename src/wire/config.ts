/**
 * How the agent speaks. It applies from the next thing said.
 *
 * In a `Config` and its sections, a setting that is left out, undefined or null stays as it is.
 */
export interface TtsConfig {
  /** A voice id, such as `'aurivox-1/ananya'`. */
  readonly voice?: string | null | undefined
  /** The language the voice reads in, as a tag such as `'hi'`. Set `stt.languages` with it. */
  readonly language?: string | null | undefined
}

/** How the agent listens. */
export interface SttConfig {
  /**
   * Every language the caller may speak, the main one first, as tags such as `'ta'` or `'en-IN'`.
   * More than one needs a model that hears several. Set `tts.language` with it.
   */
  readonly languages?: readonly string[] | null | undefined
  /** Which recognizer listens: `'audira'` hears one language, `'audira-multi'` hears several. */
  readonly model?: string | null | undefined
  /**
   * How long to wait through a pause before deciding that the caller has finished: a whole number from 0
   * (`PATIENCE_MIN`) to 10 (`PATIENCE_MAX`). Higher waits longer. It is a scale, not a time. It
   * applies at once; the other settings here wait for the end of the caller's turn.
   */
  readonly patience?: number | null | undefined
}

/** When your brain is told that the caller has gone quiet. */
export interface IdleConfig {
  /** How long the silence lasts first. 0 turns this off. */
  readonly timeoutMs?: number | null | undefined
}

/**
 * The short line, such as "Let me check.", that Voqalize says while your brain thinks. It is on
 * unless you turn it off. Turn it off if your brain opens its replies with one of its own.
 */
export interface AckConfig {
  readonly enabled?: boolean | null | undefined
}

/**
 * Whether the call goes on when the socket to your brain drops. Voqalize then opens a new socket
 * with the same session id and sends every turn again that had no answer. Off by default: turn it
 * on only if your brain can find a call's state again by its session id. Needs `session.canRedial`.
 */
export interface RedialConfig {
  readonly enabled?: boolean | null | undefined
}

/**
 * The line Voqalize says when your brain is slow to answer. Your answer still plays after it. Turn
 * it off, or raise `afterMs`, if your brain is sometimes slow or silent on purpose. Needs
 * `session.canLate`.
 */
export interface LateConfig {
  readonly enabled?: boolean | null | undefined
  /** How long to wait first, from 5000 to 120000. */
  readonly afterMs?: number | null | undefined
  /** Your own words, up to 200 characters, spoken as written. `''` goes back to Voqalize's line. */
  readonly text?: string | null | undefined
}

/**
 * Settings of a call, for `session.configure()`. Name only what you want to change.
 *
 * To change the language, set both `tts.language` and `stt.languages`, even when they differ: one
 * is what the agent speaks, the other what it understands.
 */
export interface Config {
  readonly tts?: TtsConfig | null | undefined
  readonly stt?: SttConfig | null | undefined
  readonly idle?: IdleConfig | null | undefined
  readonly ack?: AckConfig | null | undefined
  readonly redial?: RedialConfig | null | undefined
  readonly late?: LateConfig | null | undefined
}

/** The lowest `SttConfig.patience`: answer as soon as possible. */
export const PATIENCE_MIN = 0
/** The highest `SttConfig.patience`: wait longest. */
export const PATIENCE_MAX = 10
