/**
 * Matches the name that a model wrote with the names that the page offers. Marks that carry meaning, such as a
 * vowel sign of Hindi, are kept: without them it is another word.
 */
import { casefold } from '../internal/py-fold.ts'

/** How many of the words must be the same for `matchLabel` to accept a name by its words alone. */
export const OVERLAP = 0.6

/**
 * The text as names are compared: without case and without the accents of Latin letters. The page
 * does the same with what it hears.
 */
export function fold(text: string): string {
  const folded = casefold(withSortedMarks(text).normalize('NFKC')).replaceAll('\u2019', "'")
  return folded.normalize('NFD').replace(/[\u0300-\u036f]+/g, '').normalize('NFC')
}

/** The words of the text, after `fold`. */
export function tokens(text: string): string[] {
  return fold(text).match(/['\p{L}\p{M}\p{N}]+/gu) ?? []
}

/**
 * The option that these words name, as the page writes it, or null when they name none or fit two
 * equally well: `matchLabel('el chalten', ['EL CHALTÉN', 'USHUAIA'])`.
 */
export function matchLabel(want: string, options: Iterable<string>): string | null {
  const wanted = tokens(want)
  if (wanted.length === 0) return null
  const key = wanted.join(' ')
  const keyed = [...new Set(options)]
    .map((option) => ({ option, words: tokens(option) }))
    .filter(({ words }) => words.length > 0)
    .map((each) => ({ ...each, key: each.words.join(' ') }))
  const exact = keyed.filter((each) => each.key === key)
  if (exact.length > 0) return onlyOne(exact)
  const longer = keyed.filter((each) => each.key.startsWith(key))
  if (longer.length === 1) return onlyOne(longer)
  const wantedSet = new Set(wanted)
  const scored = keyed.map(({ option, words }) => ({ option, score: overlap(wantedSet, new Set(words)) }))
  const best = scored.reduce((most, { score }) => Math.max(most, score), 0)
  return best < OVERLAP ? null : onlyOne(scored.filter(({ score }) => score === best))
}

const onlyOne = (hits: readonly { readonly option: string }[]): string | null => (hits.length === 1 ? hits[0]!.option : null)

/** The Dice coefficient: 1 when all words are the same, 0 when none is. */
function overlap(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  return (2 * a.intersection(b).size) / (a.size + b.size)
}

/** More marks in a row than any word has. The two half-width sound signs become marks. */
const MANY_MARKS = /[\p{M}\uff9e\uff9f]{65,}/gu

/**
 * `normalize` puts the marks behind a letter in order, and takes quadratic time for it: seconds for a hundred
 * thousand of them, in which every call in the process stands still. This puts long rows in that order before,
 * which does not change what `normalize('NFKC')` gives.
 */
function withSortedMarks(text: string): string {
  return text.replace(MANY_MARKS, (row) => {
    const marks = [...row].flatMap((mark) => [...mark.normalize('NFKD')])
    const kinds = [...new Set(marks)]
    // A mark that never moves: the others stay on their side of it.
    const fixed = new Set(kinds.filter((mark) => !isSwapped(mark, '\u0334') && !isSwapped('\u0345', mark)))
    const order = kinds.filter((mark) => !fixed.has(mark)).sort((a, b) => (isSwapped(a, b) ? 1 : isSwapped(b, a) ? -1 : 0))
    // Marks of the same rank keep the order in which they were written.
    const ranks = new Map<string, number>()
    let rank = 0
    for (const [i, mark] of order.entries()) {
      if (i > 0 && isSwapped(mark, order[i - 1]!)) rank++
      ranks.set(mark, rank)
    }
    let out = ''
    let open: string[] = []
    const close = (): void => {
      out += open.sort((a, b) => ranks.get(a)! - ranks.get(b)!).join('')
      open = []
    }
    for (const mark of marks) {
      if (!fixed.has(mark)) open.push(mark)
      else {
        close()
        out += mark
      }
    }
    close()
    return out
  })
}

/** Whether Unicode's order puts the second mark before the first. */
const isSwapped = (first: string, second: string): boolean => first !== second && (first + second).normalize('NFD') === second + first
