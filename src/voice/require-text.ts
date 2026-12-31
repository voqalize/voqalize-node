import { describe } from '../internal/turn.ts'

/** Throws for an option that must be text and is not: plain JavaScript may forget one. */
export function requireText(brain: string, options: Readonly<Record<string, unknown>>): void {
  for (const [name, value] of Object.entries(options)) {
    if (typeof value !== 'string') throw new TypeError(`${brain} needs ${name}, a string, not ${describe(value)}`)
  }
}
