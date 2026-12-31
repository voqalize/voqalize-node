/** How much a move changes, from nothing to something the person owns. The class decides the rest. */
export const MoveClass = Object.freeze({
  /** Changes only what is in view: scrolls to, rings, opens a tab. */
  LOOK: 'look',
  /** Opens another page or item. */
  NAVIGATE: 'navigate',
  /** Changes the page and can be undone: a filter, a sort, a search. */
  REVERSIBLE: 'reversible',
  /** Changes something the person owns, after they said yes: adds to the cart, books. */
  CONFIRMED: 'confirmed',
} as const)
export type MoveClass = (typeof MoveClass)[keyof typeof MoveClass]

/**
 * How a move reaches the page. A `cue` is written inside the reply and happens as its words are
 * spoken. A `tool` move happens when the model calls a tool.
 */
export type Delivery = 'cue' | 'tool'

/** What a class of moves does. */
export interface Policy {
  /** How a move of this class may reach the page. The first is the usual one. */
  readonly deliveries: readonly Delivery[]
  /** How many times a move that failed is tried again by itself. */
  readonly retries: number
  /** Whether the page must say how to check that it worked. */
  readonly needsEffect: boolean
  /** Whether the page must say how to undo it. */
  readonly needsUndo: boolean
  /** What the model hears afterwards: only a failure, always one line, or a turn of its own. */
  readonly tellsModel: 'on_failure' | 'always' | 'talk_through'
  /** Whether it waits for the move before it. */
  readonly serial: boolean
}

/** The policy of each class. */
export const POLICY: Readonly<Record<MoveClass, Policy>> = Object.freeze({
  look: Object.freeze({
    deliveries: Object.freeze(['cue', 'tool'] as const),
    retries: 0,
    needsEffect: false,
    needsUndo: false,
    tellsModel: 'on_failure',
    serial: false,
  }),
  navigate: Object.freeze({
    deliveries: Object.freeze(['cue', 'tool'] as const),
    retries: 1,
    needsEffect: false,
    needsUndo: false,
    tellsModel: 'always',
    serial: true,
  }),
  reversible: Object.freeze({
    deliveries: Object.freeze(['cue', 'tool'] as const),
    retries: 1,
    needsEffect: true,
    needsUndo: true,
    tellsModel: 'always',
    serial: true,
  }),
  confirmed: Object.freeze({
    deliveries: Object.freeze(['tool'] as const),
    retries: 0,
    needsEffect: true,
    needsUndo: false,
    tellsModel: 'talk_through',
    serial: true,
  }),
})

/** Whether a move of this class may be written inside a reply. */
export function cueable(moveClass: MoveClass): boolean {
  return POLICY[moveClass].deliveries.includes('cue')
}
