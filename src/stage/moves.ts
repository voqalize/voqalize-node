import { notImplemented } from '../internal/not-implemented.ts'
import type { MoveClass } from './policy.ts'

/** How many arguments a move with a verb may take. */
export const MAX_ARGS = 4
/** How many arguments a move that only a tool makes may take. */
export const MAX_TOOL_ARGS = 12

/** One thing the agent can do on the page. */
export class Move {
  /** Its name on the wire, such as `'core.show'`. */
  readonly id: string
  /** The word the model writes for it in a reply (`{show: Rooms}`), or null for a tool's move. */
  readonly verb: string | null
  /** How much it changes. */
  readonly class: MoveClass
  /** The names of its arguments, in the order a cue gives them. */
  readonly args: readonly string[]
  /** The line of the prompt that teaches the model to use it. */
  readonly say: string
  /**
   * Phrases that say this move is happening, such as `'opening the * calendar'`, in every language
   * you serve. A `*` stands for up to three words. A turn that says one and never makes the move is
   * reported by `Stage.endTurn`.
   */
  readonly claims: readonly string[]
  /** The things it acts on, such as `'calendar'`: a promise about one counts as a claim too. */
  readonly objects: readonly string[]

  /** Throws a `RangeError` that says what is wrong with it. */
  constructor(_fields: {
    readonly id: string
    readonly verb: string | null
    readonly class: MoveClass
    readonly args?: readonly string[] | undefined
    readonly say?: string | undefined
    readonly claims?: readonly string[] | undefined
    readonly objects?: readonly string[] | undefined
  }) {
    notImplemented('Move', 2)
  }
}

/** The moves your brain knows. No two have the same id or the same verb. */
export class MoveSet {
  constructor(_moves: Iterable<Move> = []) {
    notImplemented('MoveSet', 2)
  }

  /** Adds one more. Throws a `RangeError` when its id or its verb is taken. */
  add(_move: Move): void {
    notImplemented('MoveSet.add', 2)
  }

  /** The move with this id, or undefined. */
  get(_id: string): Move | undefined {
    return notImplemented('MoveSet.get', 2)
  }

  /** The move that a reply names with this word, or undefined. */
  byVerb(_verb: string): Move | undefined {
    return notImplemented('MoveSet.byVerb', 2)
  }

  /** Whether there is a move with this id. */
  has(_id: string): boolean {
    return notImplemented('MoveSet.has', 2)
  }

  /** Every verb that a reply may use. */
  get verbs(): ReadonlySet<string> {
    return notImplemented('MoveSet.verbs', 2)
  }

  /** How many moves there are. */
  get size(): number {
    return notImplemented('MoveSet.size', 2)
  }

  /** The moves, in the order they were added. */
  [Symbol.iterator](): IterableIterator<Move> {
    return notImplemented('MoveSet[Symbol.iterator]', 2)
  }
}
