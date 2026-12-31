/** Spaces, word characters and folding against Python 3.12: every character, and some thousand texts. */
import { expect, test } from 'vitest'
import { casefold } from '../../src/internal/py-fold.ts'
import { isPySpace, isWordChar, pySplit, pyStrip, pyStripStart } from '../../src/internal/py-space.ts'
import { answers, readGenerated } from '../support/python-text.ts'

interface Data {
  readonly unicode: string
  readonly assigned: readonly number[]
  readonly space: readonly number[]
  readonly word: readonly number[]
  readonly casefold: Readonly<Record<string, string>>
  readonly texts: readonly { readonly in: string; readonly casefold: string; readonly strip: string; readonly lstrip: string; readonly split: readonly string[] }[]
}
const data = readGenerated<Data>('pyunicode.json')

/** The characters for which the two differ, and whether Python knows each. */
function differing(differs: (char: string, code: number) => boolean): { known: string[]; newer: string[] } {
  const found = { known: [] as string[], newer: [] as string[] }
  const assigned = answers(data.assigned)
  for (let code = 0; code < 0x110000; code++) {
    const isKnown = assigned.next().value
    const char = String.fromCodePoint(code)
    if (differs(char, code)) found[isKnown ? 'known' : 'newer'].push(code.toString(16))
  }
  return found
}

test('the data is of the Unicode version that the comments name', () => expect(data.unicode).toBe('15.0.0'))

test('every space of Python is a space, and nothing else is', () => {
  const space = answers(data.space)
  expect(differing((char) => isPySpace(char) !== space.next().value)).toEqual({ known: [], newer: [] })
})

test('every word character of Python is one; only characters newer than its Unicode are more', () => {
  const word = answers(data.word)
  const { known, newer } = differing((char) => isWordChar(char) !== word.next().value)
  expect(known).toEqual([])
  // Letters and digits that came with Unicode 15.1, 16 and 17. Most are Chinese characters.
  expect(newer).toContain('1c89')
  expect(newer).toHaveLength(9661)
})

test('every character folds as in Python; only capitals newer than its Unicode do not', () => {
  const { known, newer } = differing((char, code) => casefold(char) !== (data.casefold[code] ?? char))
  expect(known).toEqual([])
  // Latin letters, and the scripts Garay and Beria Erfeh.
  const range = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, i) => (from + i).toString(16))
  expect(newer).toEqual([
    '1c89', 'a7cb', 'a7cc', 'a7ce', 'a7d2', 'a7d4', 'a7da', 'a7dc', ...range(0x10d50, 0x10d65), ...range(0x16ea0, 0x16eb8),
  ])
})

test('whole texts fold, strip and split as in Python', () => {
  expect(data.texts.length).toBeGreaterThan(1500)
  for (const { in: text, ...expected } of data.texts) {
    const got = { casefold: casefold(text), strip: pyStrip(text), lstrip: pyStripStart(text), split: pySplit(text) }
    expect(got, JSON.stringify(text)).toEqual(expected)
  }
})

test.each<[string, string, string]>([
  ['a sigma at the end of a word', 'ΑΣ ΣΑΣ', 'ας σας'.replaceAll('ς', 'σ')],
  ['sharp s, small and capital', 'Straße ẞ', 'strasse ss'],
  ['the i of Turkish', 'İI\u0131i', 'i\u0307i\u0131i'],
  ['the long s and the sign for kelvin', '\u017f\u212a', 'sk'],
  ['Cherokee, which folds to its capitals', '\uab70\u13a0\u13f8', '\u13a0\u13a0\u13f0'],
])('%s', (_name, text, expected) => expect(casefold(text)).toBe(expected))

test('a long run of spaces inside the text takes no time', () => {
  const text = `a${' '.repeat(1_000_000)}b`
  expect([pyStrip(text).length, pyStripStart(text).length, pySplit(text)]).toEqual([1_000_002, 1_000_002, ['a', 'b']])
})
