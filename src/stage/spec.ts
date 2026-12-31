import { readFileSync } from 'node:fs'
import { pyStripStart } from '../internal/py-space.ts'
import type { Move, MoveSet } from './moves.ts'
import type { MoveClass } from './policy.ts'
import { fromDocument, parseSpecText } from './spec-json.ts'
import { kitOf, StageSpecModel } from './spec-model.ts'
import { checkSpecDocument, readKit, SCHEMA_FILE, type PluginSide } from './spec-rules.ts'

export { KITS_DIR, PLUGIN_CLASSES, PLUGIN_DEADLINES_MS, WINDOW, type PluginSide } from './spec-rules.ts'

/** The version of the Stage Spec format that this SDK reads. */
export const SPEC_VERSION = 1
/** The shortest time between two remarks of the agent about what the visitor did. */
export const REACT_GAP_MS = 30_000
/** How long the visitor must be quiet before the agent remarks on what they did. */
export const REACT_QUIET_MS = 1500

/** The type of a plain value in a spec. */
export type Scalar = 'string' | 'integer' | 'number' | 'boolean'
/** A plain value in a spec. */
export type Value = string | number | boolean | null

/** What an array holds. */
export interface ItemSpec {
  readonly type: Scalar
  /** The only values it takes, or null for any. */
  readonly enum: readonly string[] | null
}

/** One argument of a move. */
export interface ArgSpec {
  readonly name: string
  readonly type: Scalar | 'array'
  /** What an array holds. Null means strings. */
  readonly items: ItemSpec | null
  /** The only values it takes, or null for any. */
  readonly enum: readonly string[] | null
  /** Whether it may be left out, or be null. */
  readonly optional: boolean
  /** Its value when left out. Null means that it has none. */
  readonly default: Value
  readonly doc: string
  /** Whether every message must have a value for it. */
  readonly required: boolean
}

/** One move, with the types of its arguments. */
export interface MoveSpec {
  readonly id: string
  /** The word a reply writes for it, or null for a move that only a tool makes. */
  readonly verb: string | null
  /** How much it changes. */
  readonly class: MoveClass
  readonly args: readonly ArgSpec[]
  /** The line of the prompt that teaches the model to use it. */
  readonly say: string
  /** Phrases that say the move is happening. See `Move.claims`. */
  readonly claims: readonly string[]
  /** The things it acts on. See `Move.objects`. */
  readonly objects: readonly string[]
  /** What it does, for whoever writes it on the page. */
  readonly doc: string
  /** Why it is the way it is. */
  readonly notes: readonly string[]
  /** The move for a `Stage`. */
  move(): Move
}

/** One field of a slice. */
export interface FieldSpec {
  readonly name: string
  readonly type: Scalar | 'array' | 'object'
  /** What an array of plain values holds. Null means strings, unless `fields` is set. */
  readonly items: ItemSpec | null
  /** The fields of an object, or of each entry of an array of objects. */
  readonly fields: readonly FieldSpec[] | null
  /** The only values it takes, or null for any. */
  readonly enum: readonly string[] | null
  /** Whether it may be left out, or be null. */
  readonly optional: boolean
  /** Whether it must never leave the page. The brain drops it if it comes. */
  readonly private: boolean
  readonly doc: string
  /** Whether a note may print it: a plain value that is not private. */
  readonly sayable: boolean
}

/** One named part of what the page shows, such as `cart`. */
export interface SliceSpec {
  readonly id: string
  readonly fields: readonly FieldSpec[]
  /** How many entries of a list the model reads at once. The rest are counted. */
  readonly window: number
  /** What it holds, for the description of the tool that reads it. */
  readonly doc: string
}

/** Something that happens on the page and changes one slice, such as `cart.changed`. */
export interface EventSpec {
  readonly id: string
  /** The slice that it changes. */
  readonly slice: string
  /** `set` replaces the slice, `merge` changes the fields that came, `clear` empties it. */
  readonly op: 'set' | 'merge' | 'clear'
  /**
   * The line for the model, such as `'{by} added to the cart: {count} items'`. Empty for none.
   *
   * A width or a precision, as in `{count:>5}`, is at most 1,048,576 characters, and so is the padding of all fields
   * together. Above either limit the note is left out and an ERROR names the event and the limit; the event still counts.
   */
  readonly note: string
  /**
   * What the agent makes of it when the visitor does it: nothing (`silent`), a line for the model's
   * next turn (`note`), or also a remark of its own once the visitor is quiet (`speak`).
   */
  readonly react: 'silent' | 'note' | 'speak'
  /** For `speak`: what the agent should say, as an instruction for the model. The limits of `note` hold here too. */
  readonly ask: string
  readonly doc: string
}

/** What an app chooses for an event of a kit. */
export interface Reaction {
  readonly react: 'silent' | 'note' | 'speak'
  readonly ask: string
}

/** Moves, slices and events that many apps share, such as the `commerce` kit. */
export interface KitSpec {
  /** The version of the kit format. */
  readonly kit: 1
  readonly id: string
  /** The kit's version, such as `'1.2.0'`. */
  readonly version: string
  readonly doc: string
  readonly moves: readonly MoveSpec[]
  readonly slices: readonly SliceSpec[]
  readonly events: readonly EventSpec[]
}

/** How an app uses a kit. */
export interface KitUse {
  readonly id: string
  /** The first number of the kit's version. */
  readonly major: number
  /** The kit's moves to use, or null for all of them. Its slices and events always come. */
  readonly moves: readonly string[] | null
  /** What to make of the kit's events, by their id, where you want something else than the kit. */
  readonly events: Readonly<Record<string, Reaction>>
}

/** Code of Voqalize's own that does one thing the steps of a move cannot. */
export interface PluginSpec {
  readonly name: string
  readonly major: number
  readonly side: PluginSide
  /** How much it changes. */
  readonly class: MoveClass
  readonly args: readonly ArgSpec[]
  /** What it returns: only these fields. */
  readonly output: readonly FieldSpec[]
  /** The only addresses it may call, such as `'https://example.com'`. */
  readonly egress: readonly string[]
  /** How long it may take. */
  readonly deadlineMs: number
  /** Whether what it reads may be personal. It is then kept out of logs. */
  readonly pii: boolean
  readonly doc: string
}

/**
 * An app's Stage Spec: what the agent can do on its page and what the page tells the agent, in one
 * JSON file that both sides read. `loadSpec` reads one, with its kits merged in.
 */
export interface StageSpec {
  readonly $schema: string | null
  /** The version of the format: 1. */
  readonly stage: 1
  readonly id: string
  /** The languages that its labels and claims are written in, as tags. */
  readonly languages: readonly string[]
  readonly kits: readonly KitUse[]
  readonly moves: readonly MoveSpec[]
  readonly slices: readonly SliceSpec[]
  readonly events: readonly EventSpec[]
  readonly plugins: readonly PluginSpec[]
  /** The move with this id, or undefined. */
  get(id: string): MoveSpec | undefined
  /** The slice with this id, or undefined. */
  slice(id: string): SliceSpec | undefined
  /** The event with this id, or undefined. */
  event(id: string): EventSpec | undefined
  /** Its moves, for a `Stage`. */
  moveSet(): MoveSet
  /** The line that teaches each cue, for your prompt. */
  promptLines(): readonly string[]
  /** The spec as one JSON text that is always written the same way. */
  canonical(): string
  /** The hash of `canonical()`, by which a page and a brain see that they read the same spec. */
  readonly sha256: string
}

/** A kit that comes with this SDK. Throws a `RangeError` when there is none with this id. */
export function loadKit(id: string): KitSpec {
  const kit = readKit(id)
  if (kit === null) throw new RangeError(`no kit '${id}'`)
  return kitOf(kit)
}

/**
 * Reads a Stage Spec: the path of a JSON file, a file URL, JSON text, or the parsed document.
 * Throws a `RangeError` that says what is wrong with it, and where: a line for each problem, such as
 * `moves.0.args.1.name: Field required`. A file that cannot be read throws Node's own error.
 *
 * Give the file or its text where you compare hashes with a page. A parsed document no longer says
 * whether a default was written `1` or `1.0`, or its digits beyond 2^53: `sha256` then takes a whole
 * number for `1`, and can differ from the hash of the text.
 */
export function loadSpec(source: string | URL | Readonly<Record<string, unknown>>): StageSpec {
  const isText = typeof source === 'string' && pyStripStart(source).startsWith('{')
  const document = typeof source !== 'string' && !(source instanceof URL)
    ? fromDocument(source)
    : parseSpecText(isText ? source : readText(source))
  return new StageSpecModel(checkSpecDocument(document))
}

function readText(path: string | URL): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(path))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ERR_ENCODING_INVALID_ENCODED_DATA') throw error
    throw new RangeError('Invalid JSON: the file is not UTF-8')
  }
}

/** The JSON Schema of a Stage Spec, for your editor. */
export function specSchema(): Record<string, unknown> {
  return JSON.parse(readFileSync(SCHEMA_FILE, 'utf8')) as Record<string, unknown>
}
