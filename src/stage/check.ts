import { notImplemented } from '../internal/not-implemented.ts'
import type { StageSpec } from './spec.ts'

/** How many tokens the lines that teach the cues may take in every request. */
export const PROMPT_BUDGET_TOKENS = 800

/** Something `checkSpec` found. */
export class Finding {
  /** An `error` will fail in a call. A `warning` probably will. */
  readonly level: 'error' | 'warning'
  /** The move, slice or event that it is about, or `'spec'`. */
  readonly where: string
  readonly message: string

  constructor(fields: { readonly level: 'error' | 'warning'; readonly where: string; readonly message: string }) {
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
  _spec: StageSpec,
  _options: { readonly budgetTokens?: number | undefined } = {},
): Finding[] {
  return notImplemented('checkSpec', 2)
}
