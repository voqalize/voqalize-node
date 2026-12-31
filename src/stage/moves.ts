import { isObject, isText, mustBe } from '../internal/must-be.ts'
import { pyRepr } from '../internal/py-repr.ts'
import { pyStrip } from '../internal/py-space.ts'
import { CALL_KEYS } from '../voice/call-guard.ts'
import { tokens } from './labels.ts'
import { cueable, POLICY, type MoveClass } from './policy.ts'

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

  /** Throws a `RangeError` that says what is wrong with it, and a `TypeError` when a field is not there. */
  constructor(fields: {
    readonly id: string
    readonly verb: string | null
    readonly class: MoveClass
    readonly args?: readonly string[] | undefined
    readonly say?: string | undefined
    readonly claims?: readonly string[] | undefined
    readonly objects?: readonly string[] | undefined
  }) {
    mustBe(isObject(fields), 'Move: its fields', 'an object')
    mustBe(isText(fields.id), 'Move: id', 'text')
    mustBe(fields.verb === null || isText(fields.verb), 'Move: verb', 'text, or null for a move that only a tool makes')
    mustBe(Object.hasOwn(POLICY, fields.class), 'Move: class', `one of ${Object.keys(POLICY).join(', ')}`)
    this.id = fields.id
    this.verb = fields.verb
    this.class = fields.class
    this.args = Object.freeze([...(fields.args ?? [])])
    this.say = fields.say ?? ''
    this.claims = Object.freeze([...(fields.claims ?? [])])
    this.objects = Object.freeze([...(fields.objects ?? [])])
    this.#check()
    Object.freeze(this)
  }

  #check(): void {
    if (pyStrip(this.id) === '') throw new RangeError('a move needs an id')
    const it = `move ${pyRepr(this.id)}`
    for (const object of this.objects) {
      if (tokens(object).length === 0) throw new RangeError(`${it}: object ${pyRepr(object)} needs a word`)
    }
    for (const claim of this.claims) {
      if (claim.split('*').some((part) => tokens(part).length === 0)) {
        throw new RangeError(`${it}: claim ${pyRepr(claim)} needs words, with a '*' only between two of them`)
      }
    }
    const { length } = this.args
    const { verb } = this
    if (verb === null) {
      if (length > MAX_TOOL_ARGS) throw new RangeError(`${it} takes ${length} arguments; at most ${MAX_TOOL_ARGS}`)
      return
    }
    if (length > MAX_ARGS) {
      throw new RangeError(`${it} takes ${length} arguments; at most ${MAX_ARGS}, since a cue carries them`)
    }
    if (!/^[a-z]{2,12}$/.test(verb)) {
      throw new RangeError(
        `${it}: verb ${pyRepr(verb)} must be one lowercase word of 2 to 12 letters, with no digit, underscore or dot`,
      )
    }
    if (CALL_KEYS.has(verb)) {
      throw new RangeError(
        `${it}: ${pyRepr(verb)} names a function call, and a reply that writes it is held back as one; `
        + 'choose another verb',
      )
    }
    if (!cueable(this.class)) {
      throw new RangeError(`${it} is ${this.class}, which is only ever made by a tool; give it no verb`)
    }
  }
}

/** The moves your brain knows. No two have the same id or the same verb. */
export class MoveSet {
  readonly #byId = new Map<string, Move>()
  readonly #byVerb = new Map<string, Move>()

  constructor(moves: Iterable<Move> = []) {
    for (const move of moves) this.add(move)
  }

  /** Adds one more. Throws a `RangeError` when its id or its verb is taken. */
  add(move: Move): void {
    mustBe(isObject(move) && isText(move.id) && (move.verb === null || isText(move.verb)), 'MoveSet: a move', 'a Move')
    const { id, verb } = move
    if (this.#byId.has(id)) throw new RangeError(`two moves have the id ${pyRepr(id)}`)
    const other = verb === null ? undefined : this.#byVerb.get(verb)
    if (verb !== null && other !== undefined) {
      throw new RangeError(`moves ${pyRepr(other.id)} and ${pyRepr(id)} share the verb ${pyRepr(verb)}`)
    }
    this.#byId.set(id, move)
    if (verb !== null) this.#byVerb.set(verb, move)
  }

  /** The move with this id, or undefined. */
  get(id: string): Move | undefined {
    return this.#byId.get(id)
  }

  /** The move that a reply names with this word, or undefined. */
  byVerb(verb: string): Move | undefined {
    return this.#byVerb.get(verb)
  }

  /** Whether there is a move with this id. */
  has(id: string): boolean {
    return this.#byId.has(id)
  }

  /** Every verb that a reply may use. */
  get verbs(): ReadonlySet<string> {
    return new Set(this.#byVerb.keys())
  }

  /** How many moves there are. */
  get size(): number {
    return this.#byId.size
  }

  /** The moves, in the order they were added. */
  [Symbol.iterator](): IterableIterator<Move> {
    return this.#byId.values()
  }
}
