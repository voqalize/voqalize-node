/** Numbers in text, as Python's `int()` and `float()` read them. `Number()` also takes `0x5` and an empty text. */
import { pyStrip } from './py-space.ts'

const DIGITS = String.raw`\p{Nd}+(?:_\p{Nd}+)*`
const INT = new RegExp(`^[+-]?${DIGITS}$`, 'u')
const FLOAT = new RegExp(`^[+-]?(?:${DIGITS}(?:\\.(?:${DIGITS})?)?|\\.${DIGITS})(?:[eE][+-]?${DIGITS})?$`, 'u')
const WORD = /^([+-]?)(?:(inf(?:inity)?)|nan)$/i

/** Null for a text that Python refuses. */
export function pyInt(text: string): number | null {
  const bare = strip(text)
  return INT.test(bare) ? Number(plain(bare)) : null
}

/** Null for a text that Python refuses. It takes `inf` and `nan`, too. */
export function pyFloat(text: string): number | null {
  const bare = strip(text)
  if (FLOAT.test(bare)) return Number(plain(bare))
  const word = WORD.exec(bare)
  if (word === null) return null
  return word[2] === undefined ? NaN : word[1] === '-' ? -Infinity : Infinity
}

/** Without the spaces around it. These four are spaces to `str.strip`, and not to a number. */
const strip = (text: string): string => (/[\x1c-\x1f]/.test(text) ? text : pyStrip(text))

const plain = (text: string): string => text.replaceAll('_', '').replace(/(?![0-9])\p{Nd}/gu, (digit) => String(digitValue(digit)))

/** Unicode keeps the ten digits of a script together, so the place among the digits before it is the value. */
export function digitValue(digit: string): number {
  const code = digit.codePointAt(0)!
  let first = code
  while (/\p{Nd}/u.test(String.fromCodePoint(first - 1))) first--
  return (code - first) % 10
}
