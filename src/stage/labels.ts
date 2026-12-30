import { notImplemented } from '../internal/not-implemented.ts'

/** How many of the words must be the same for `matchLabel` to accept a name by its words alone. */
export const OVERLAP = 0.6

/**
 * The text as names are compared: without case and without the accents of Latin letters. The page
 * does the same with what it hears.
 */
export function fold(_text: string): string {
  return notImplemented('fold', 2)
}

/** The words of the text, after `fold`. */
export function tokens(_text: string): string[] {
  return notImplemented('tokens', 2)
}

/**
 * The option that these words name, as the page writes it, or null when they name none or fit two
 * equally well: `matchLabel('el chalten', ['EL CHALTÉN', 'USHUAIA'])`.
 */
export function matchLabel(_want: string, _options: Iterable<string>): string | null {
  return notImplemented('matchLabel', 2)
}
