/** Port of Python's `unit/stage/test_labels.py`, and a comparison with Python on some thousand names. */
import { expect, test } from 'vitest'
import { fold, matchLabel, tokens } from '../../../src/stage/labels.ts'
import { answers, readGenerated } from '../../support/python-text.ts'

interface Data {
  readonly fold: readonly (readonly [text: string, folded: string, tokens: readonly string[]])[]
  readonly match: readonly (readonly [want: string, options: readonly string[], option: string | null])[]
}

test('fold strips Latin accents and keeps other marks', () => {
  expect(fold('EL CHALTÉN')).toBe('el chalten')
  expect(fold('Ñuñoa\u2019s')).toBe("nunoa's")
  // A vowel sign of Devanagari is part of the word, not an accent.
  expect(fold('हिंदी')).toBe('हिंदी')
  expect(fold('ＲＯＯＭＳ')).toBe('rooms')
})

test('tokens are words of any script', () => {
  expect(tokens('Está en la sección Música, ¿sí?')).toEqual(['esta', 'en', 'la', 'seccion', 'musica', 'si'])
})

test('an exact match ignores case, accents and punctuation', () => {
  expect(matchLabel('el chalten', ['Rooms', 'EL CHALTÉN'])).toBe('EL CHALTÉN')
  expect(matchLabel('Rooms!', ['rooms', 'Room service'])).toBe('rooms')
})

test('a unique prefix', () => expect(matchLabel('Pricing', ['Pricing plans', 'FAQ'])).toBe('Pricing plans'))

test('an ambiguous prefix is null', () => expect(matchLabel('Suite', ['Suite Deluxe', 'Suite Standard'])).toBeNull())

test('the best overlap of words', () => {
  const options = ['Deluxe Room with View', 'Garden Suite', 'Family Room']
  expect(matchLabel('the deluxe room view', options)).toBe('Deluxe Room with View')
  expect(matchLabel('rooftop bar', options)).toBeNull()
})

test('two options that fold alike are ambiguous', () => {
  expect(matchLabel('rooms', ['Rooms', 'ROOMS'])).toBeNull()
  expect(matchLabel('rooms', ['Rooms', 'Rooms'])).toBe('Rooms')
})

test('an empty want is null', () => expect(matchLabel('  ...', ['Rooms'])).toBeNull())

test('names fold, split and match as in Python', () => {
  const data = readGenerated<Data>('text_rules.json')
  for (const [text, folded, words] of data.fold) expect([fold(text), tokens(text)], JSON.stringify(text)).toEqual([folded, words])
  expect(data.match.filter(([, , option]) => option !== null).length).toBeGreaterThan(500)
  for (const [want, options, option] of data.match) expect(matchLabel(want, options), JSON.stringify([want, options])).toBe(option)
})

test('every letter, mark and number of Python is part of a word, and only newer characters are more', () => {
  const data = readGenerated<{ readonly assigned: readonly number[]; readonly letter_mark_number: readonly number[] }>('pyunicode.json')
  const [assigned, inWord] = [answers(data.assigned), answers(data.letter_mark_number)]
  const wrong: string[] = []
  for (let code = 0; code < 0x110000; code++) {
    const [isKnown, expected] = [assigned.next().value, inWord.next().value]
    // What the fold makes of a character is compared above. Here only what it leaves as it is can be seen.
    const char = String.fromCodePoint(code)
    if (isKnown && fold(char) === char && char !== "'" && (tokens(char).length > 0) !== expected) wrong.push(code.toString(16))
  }
  expect(wrong).toEqual([])
})

test('long rows of marks fold as short ones do', () => {
  // Every kind of mark, those that never move, and the two signs that become marks. Below 65 nothing is sorted by us.
  const marks = [...'\u0334\u0316\u0301\u0345\u0327\u3099\uff9e\u05b0\u05b9\u064b\u0651\u093c\u094d\u093e\u0f71\u0f72\u0f73\u0f74\u0f81\u0344\u0300\u1dce\u302a\u20dd\u0488']
  let seed = 7
  const next = (below: number): number => (seed = (seed * 48271) % 2147483647) % below
  for (let i = 0; i < 300; i++) {
    const row = Array.from({ length: 65 + next(60) }, () => marks[next(marks.length)]!).join('')
    const plain = row.normalize('NFKC').toLowerCase().replaceAll('\u0345', '\u03b9').normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC')
    expect(fold(`a${row}b`).slice(-plain.length - 1)).toBe(`${plain}b`)
  }
})

// The second row has a mark of the lowest rank there is, the third a sign that only becomes a mark.
test.each(['\u0301\u0316\u05b0', '\u05b0\u0334', '\u0651\uff9e'])('some hundred thousand times %j behind a letter takes no time', (marks) => {
  // Without the sort it is minutes.
  expect(tokens(`a${marks.repeat(300_000)}`)).toHaveLength(1)
})
