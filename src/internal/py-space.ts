/**
 * The characters that Python calls spaces and word characters. JavaScript's `\s` and `trim()` differ: they
 * take U+FEFF, and leave U+001C to U+001F and U+0085. Its `\w` is ASCII only, and `\b` follows it.
 *
 * All 1,114,112 characters were compared with Python 3.12 (`parity/python/pyunicode.py`). They differ only
 * where Node knows a character that is newer than Unicode 15.0; a newer Python does as Node.
 */

/** What `str.isspace` and `\s` take, as the body of a character class: `[${PY_SPACE}]`. With or without the `u` flag. */
export const PY_SPACE = String.raw`\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000`

/**
 * What `\w` takes, as the body of a character class. Needs the `u` flag. Marks are not in it: the vowel
 * signs of Hindi and Tamil are not word characters in Python.
 */
export const WORD = String.raw`\p{L}\p{N}_`

const SPACE = new RegExp(`^[${PY_SPACE}]$`)
const WORD_CHAR = new RegExp(`^[${WORD}]$`, 'u')
const START = new RegExp(`^[${PY_SPACE}]+`)
const NOT_SPACES = new RegExp(`[^${PY_SPACE}]+`, 'g')

/** Whether this one character is a space in Python. */
export function isPySpace(char: string): boolean {
  return SPACE.test(char)
}

/** Whether this one character is what Python's `\w` takes. Give a whole character, not half of a pair. */
export function isWordChar(char: string): boolean {
  return WORD_CHAR.test(char)
}

/** Python's `str.lstrip()`. */
export function pyStripStart(text: string): string {
  return text.replace(START, '')
}

/** Python's `str.strip()`. */
export function pyStrip(text: string): string {
  const rest = pyStripStart(text)
  let end = rest.length
  // Not a pattern that ends in `$`: it takes quadratic time on a long run of spaces inside the text.
  while (end > 0 && isPySpace(rest[end - 1]!)) end--
  return rest.slice(0, end)
}

/** Python's `str.split()`: the words between spaces, and none that is empty. */
export function pySplit(text: string): string[] {
  return text.match(NOT_SPACES) ?? []
}
