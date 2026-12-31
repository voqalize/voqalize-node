import { isObject, isText, mustBe } from '../internal/must-be.ts'
import { pyRepr } from '../internal/py-repr.ts'
import { PY_SPACE } from '../internal/py-space.ts'
import { findSpokenCall, looksLikeCall } from '../voice/call-guard.ts'
import { MoveClass } from './policy.ts'
import type { MoveSpec, StageSpec } from './spec.ts'

/** How many tokens the lines that teach the cues may take in every request. */
export const PROMPT_BUDGET_TOKENS = 800

const TAUGHT = new RegExp(`\\{([a-z]{2,12})[${PY_SPACE}]*[:}]`, 'g')
/** The guard decides by the first word of a reply. Longer beginnings are not tried one by one. */
const LONGEST_OPENING = 64

/** Something `checkSpec` found. */
export class Finding {
  /** An `error` will fail in a call. A `warning` probably will. */
  readonly level: 'error' | 'warning'
  /** The move, slice or event that it is about, or `'spec'`. */
  readonly where: string
  readonly message: string

  constructor(fields: { readonly level: 'error' | 'warning'; readonly where: string; readonly message: string }) {
    mustBe(isObject(fields), 'Finding: its fields', 'an object')
    for (const name of ['level', 'where', 'message'] as const) mustBe(isText(fields[name]), `Finding: ${name}`, 'text')
    this.level = fields.level
    this.where = fields.where
    this.message = fields.message
  }

  /** `error: core.show: …` */
  toString(): string {
    return `${this.level}: ${this.where}: ${this.message}`
  }
}

/** What is wrong with a spec that `loadSpec` accepts. `voqalize stage check` prints this. */
export function checkSpec(
  spec: StageSpec,
  options: { readonly budgetTokens?: number | undefined } = {},
): Finding[] {
  const { budgetTokens = PROMPT_BUDGET_TOKENS } = options
  const out: Finding[] = []
  const add = (level: Finding['level'], where: string, message: string): void =>
    void out.push(new Finding({ level, where, message }))
  const verbs = new Set(spec.moves.map(({ verb }) => verb))

  for (const move of spec.moves) {
    const { id, verb, say } = move
    if (verb !== null) {
      for (const message of heldBack(move)) add('error', id, message)
      const taught = new Set(Array.from(say.matchAll(TAUGHT), ([, word]) => word!))
      if (say === '') add('warning', id, `no say line: the model is never taught {${verb}: …}`)
      else if (!taught.has(verb)) {
        add('warning', id, `its say line never writes {${verb}: …}, so the model learns no example of it`)
      }
      for (const other of [...taught].filter((word) => !verbs.has(word)).sort()) {
        add('error', id, `its say line teaches {${other}: …}, which no move declares: the model writes it and it is dropped`)
      }
    } else if (move.class !== MoveClass.LOOK && move.claims.length === 0 && move.objects.length === 0) {
      add('warning', id, 'a move that changes the page with no claims or objects: a reply promising it and never sending it goes unnoticed')
    }
    for (const arg of move.args) {
      if (arg.enum?.length === 0) add('error', id, `${arg.name}'s enum allows nothing`)
    }
  }

  const characters = spec.promptLines().reduce((sum, line) => sum + [...line].length, 0)
  const tokens = Math.floor(characters / 4)
  if (tokens > budgetTokens) {
    add('warning', 'spec', `the cue lines take about ${tokens} tokens in every request; the budget is ${budgetTokens}`)
  }
  const changed = new Set(spec.events.map(({ slice }) => slice))
  for (const { id } of spec.slices) {
    if (!changed.has(id)) add('warning', id, 'no event changes this slice: it always reads unknown')
  }
  return out
}

/** The cue as a reply would write it, with words for its arguments. */
function sample({ verb, args }: MoveSpec): string {
  if (args.length === 0) return `{${verb}}`
  return `{${verb}: ${args.map((arg) => arg.enum?.[0] ?? 'Rooms').join(' | ')}}`
}

/** What the guard against calls written as text would do to this cue. */
function heldBack(move: MoveSpec): string[] {
  const cue = sample(move)
  const out: string[] = []
  const opening = `${cue} Here they are.`
  const start = [...opening.slice(0, 2 * LONGEST_OPENING)].slice(0, LONGEST_OPENING)
  if (start.some((_, i) => looksLikeCall(start.slice(0, i + 1).join('')) === true) || looksLikeCall(opening) === true) {
    out.push(`a reply opening with ${pyRepr(cue)} is taken for a function call written as text and held back: choose another verb`)
  }
  if (looksLikeCall(opening) === null) {
    out.push(`a reply opening with ${pyRepr(cue)} is held until more comes: its speech waits`)
  }
  if (findSpokenCall(`Of course. ${cue} Here they are.`) !== -1) {
    out.push(`${pyRepr(cue)} in the middle of a reply is taken for a function call and cut there`)
  }
  return out
}
