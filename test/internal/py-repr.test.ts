/**
 * Python's `repr()` of a string. Each result was read off Python 3.12. All 1,114,112 characters were
 * compared once: they differ only where Node's Unicode is newer and knows a character that Python's
 * does not, which Python then writes as an escape. A newer Python does as Node.
 */
import { expect, test } from 'vitest'
import { pyAscii, pyRepr, pyReprValue, pyStr } from '../../src/internal/py-repr.ts'
import { readJson } from '../../src/wire/json.ts'

test.each<[string, string, string]>([
  ['nothing', '', `''`],
  ['a tab, a new line and a return', 'a\tb\nc\rd', String.raw`'a\tb\nc\rd'`],
  ['only a single quote', "it's", `"it's"`],
  ['only double quotes', 'say "hi"', `'say "hi"'`],
  ['both quotes', `it's "q"`, String.raw`'it\'s "q"'`],
  ['a backslash, before a quote too', "a'b\\", String.raw`"a'b\\"`],
  ['control characters', '\x00\x0b\x1b\x7f\x85', String.raw`'\x00\x0b\x1b\x7f\x85'`],
  ['invisible ones below 256', '\u00a0\u00ad', String.raw`'\xa0\xad'`],
  ['the last below 256, and the first above', '\u00ff\u0100', `'\u00ff\u0100'`],
  ['spaces of other scripts', 'a \u1680\u2003\u3000', String.raw`'a \u1680\u2003\u3000'`],
  ['line and paragraph separators', '\u2028\u2029', String.raw`'\u2028\u2029'`],
  ['joiners and marks of direction', '\u200b\u200d\u202e\ufeff\u0600', String.raw`'\u200b\u200d\u202e\ufeff\u0600'`],
  ['private and unassigned characters', '\ue000\u0378\uffff', String.raw`'\ue000\u0378\uffff'`],
  ['half of a pair', '\ud83d\u{1f642}\ude00', String.raw`'\ud83d` + '\u{1f642}' + String.raw`\ude00'`],
  ['the same above 65535', '\u{1d173}\u{e0001}\u{10ffff}', String.raw`'\U0001d173\U000e0001\U0010ffff'`],
  ['what can be read, in any script', 'नमस्ते தமிழ் 語 é 🙂\u{10000}', "'नमस्ते தமிழ் 語 é 🙂\u{10000}'"],
])('%s', (_name, text, expected) => expect(pyRepr(text)).toBe(expected))

test('-0 is the float -0.0 wherever a value becomes text', () => {
  expect([pyReprValue(-0), pyStr(-0), pyAscii(-0), pyReprValue({ a: [-0, 0] })]).toEqual(['-0.0', '-0.0', '-0.0', "{'a': [-0.0, 0]}"])
})

// Approved, the numbers rule: Python reads the JSON text `-0` as the int 0 and writes `0`. `JSON.parse` gives -0 for it.
test('the JSON text -0 is -0.0, as nothing can tell it from the text -0.0', () => {
  expect(['-0', '-0.0', '0'].map((text) => pyStr(readJson(text)))).toEqual(['-0.0', '-0.0', '0'])
})

// Approved: Python 3.12 knows Unicode 15.0 and writes an escape for what came later; a newer Python writes other ones.
test('a character newer than Unicode 15.0 is written as it is', () => {
  expect(pyRepr('tired \u{1fae9}')).toBe("'tired \u{1fae9}'")
})
