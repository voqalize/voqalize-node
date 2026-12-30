import { notImplemented } from '../internal/not-implemented.ts'

/** The longest a cue may be, braces included. An opened brace that runs past it is plain text. */
export const MAX_CUE = 220
/** The longest an argument of a cue may be. */
export const MAX_ARG = 80
/** How much of the text after a cue is sent with it. */
export const AT_CHARS = 48
/** How many words must follow a cue before it is sent. */
export const RELEASE_TOKENS = 3
/** The same for a script without spaces, in characters. */
export const RELEASE_CHARS = 12

/** A cue as the model wrote it in a reply, before anyone looked at what the page has. */
export interface RawCue {
  /** The word it begins with. */
  readonly verb: string
  /** Its arguments, as the model wrote them. */
  readonly args: readonly string[]
  /** The words that follow it, up to `AT_CHARS` characters. Empty at the end of the reply. */
  readonly at: string
  /** How many characters are spoken before it in this piece of speech. */
  readonly before: number
  /** Which piece of speech of the turn it is in, from 0. */
  readonly unit: number
  /** Whether your `backstop` added it, and not the model. */
  readonly auto: boolean
  /** The arguments to send instead of `args`, once someone chose them, or null. */
  readonly resolved: readonly string[] | null
  /** The sentence it is in, as far as it was said. */
  readonly sentence: string
}

/**
 * A cue that a `backstop` adds: its verb, its arguments, and, if it does not belong at the start of
 * the sentence, how many characters into it.
 */
export type AutoCue =
  | readonly [verb: string, args: readonly string[]]
  | readonly [verb: string, args: readonly string[], offset: number]

/**
 * Adds cues to a sentence: called with each finished sentence, its number in the reply, and the
 * verb and arguments of the cues that the model put in it.
 */
export type AutoCues = (
  sentence: string,
  index: number,
  placed: readonly (readonly [verb: string, args: readonly string[]])[],
) => readonly AutoCue[]

/** Looks at one cue before it is sent: returns it, changed or not, or null, or nothing, to drop it. */
export type CheckCue = (cue: RawCue) => RawCue | null | void

/** The options of `CueParser`. */
export interface CueParserOptions {
  /** Adds cues to sentences that the model left without one. */
  readonly auto?: AutoCues | null | undefined
  /** Which piece of speech of the turn this is, from 0. */
  readonly unit?: number | undefined
  /** Told of a cue whose verb is not one of yours. */
  readonly onUnknown?: ((cue: RawCue) => void) | null | undefined
  /** Looks at each cue before `auto` is asked, so that a cue it drops leaves the sentence free. */
  readonly check?: CheckCue | null | undefined
}

/**
 * Takes the cues out of one piece of speech while the model writes it. `Stage.cued` does this for
 * you.
 */
export class CueParser {
  constructor(_verbs: Iterable<string>, _options: CueParserOptions = {}) {
    notImplemented('CueParser', 2)
  }

  /** Takes the next text. Gives the part to speak, and the cues that are ready. */
  feed(_chunk: string): [text: string, cues: RawCue[]] {
    return notImplemented('CueParser.feed', 2)
  }

  /** The end of the speech: gives what was held back, and the cues still waiting. */
  flush(): [text: string, cues: RawCue[]] {
    return notImplemented('CueParser.flush', 2)
  }
}

/** The text cut into its sentences and lines. */
export function sentences(_text: string): string[] {
  return notImplemented('sentences', 2)
}
