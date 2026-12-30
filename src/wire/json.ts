/**
 * JSON as Python's `json` reads and writes it, for the two texts that the wire passes on as they
 * are: `init` and `data`. What they hold can be private, so no error here quotes it, and none
 * carries the engine's own error, which does.
 */
import { randomUUID } from 'node:crypto'

/** The deepest nesting that Python's codec reads, measured on 0.18.0 with CPython 3.12. */
const MAX_DEPTH = 9993
/** The longest whole number that Python reads. */
const MAX_DIGITS = 4300

/**
 * A string, a number or one of the three words that only Python reads. The string comes first, so
 * that nothing inside one is taken for a word, and an open one runs to the end of the text.
 */
const TOKENS = /"[^"\\]*(?:\\.[^"\\]*)*(?:"|\\?$)|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|-?Infinity|NaN/gs

/** `JSON.parse`, whose third argument for the reviver, the text of a plain value, TypeScript does not know yet. */
const parseWithSource = JSON.parse as (
  text: string,
  reviver: (this: unknown, key: string, value: unknown, context: { readonly source?: string }) => unknown,
) => unknown

/** The value of a JSON text. Throws a `SyntaxError` for a text that Python refuses too. */
export function readJson(text: string): unknown {
  if (text.length > 2 * MAX_DEPTH) checkDepth(text)
  if (text.length > MAX_DIGITS && hasLongRun(text)) checkDigits(text)
  try {
    return JSON.parse(text)
  } catch {
    // Only now, because these are rare: Python also reads NaN, Infinity and -Infinity.
  }
  if (!/NaN|Infinity/.test(text)) throw new SyntaxError('not valid JSON')
  const { readable, nan } = withoutWords(text)
  try {
    return parseWithSource(readable, (_key, value, { source }) => (source === nan ? NaN : value))
  } catch {
    throw new SyntaxError('not valid JSON')
  }
}

/** The text with a number in place of each word that only Python reads, and the spelling that stands for NaN. */
function withoutWords(text: string): { readonly readable: string; readonly nan: string } {
  // Each word becomes a number too large for JavaScript, with spaces around it so that it joins
  // nothing. The one for NaN has a spelling that the text itself does not hold.
  let nan = '1e99999'
  while (text.includes(nan)) nan += '9'
  const readable = text.replace(TOKENS, (token) => {
    if (token === 'NaN') return ` ${nan} `
    if (token === 'Infinity') return ' 1e9999 '
    return token === '-Infinity' ? ' -1e9999 ' : token
  })
  return { readable, nan }
}

/**
 * Whether the field of this name, in the object that a good JSON text holds, is written as a whole
 * number. One of more than 308 digits is infinite in JavaScript and a number in Python.
 */
export function isWholeNumber(text: string, field: string): boolean {
  const found = new Map<unknown, boolean>()
  const top = parseWithSource(withoutWords(text).readable, function (key, value, { source }) {
    if (key === field) found.set(this, source !== undefined && /^-?\d+$/.test(source))
    return value
  })
  return found.get(top) === true
}

/** Whether more digits than allowed stand in a row. A pattern would take quadratic time on many shorter runs. */
function hasLongRun(text: string): boolean {
  let run = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    run = code >= 0x30 && code <= 0x39 ? run + 1 : 0
    if (run > MAX_DIGITS) return true
  }
  return false
}

function checkDigits(text: string): void {
  for (const [token] of text.matchAll(TOKENS)) {
    if (/^-?\d+$/.test(token) && token.length - (token.startsWith('-') ? 1 : 0) > MAX_DIGITS) {
      throw new SyntaxError(`a whole number has more than ${MAX_DIGITS} digits`)
    }
  }
}

function checkDepth(text: string): void {
  let depth = 0
  for (const [bracket] of text.matchAll(/"[^"\\]*(?:\\.[^"\\]*)*(?:"|\\?$)|[[\]{}]/gs)) {
    if (bracket === '[' || bracket === '{') depth++
    else if (bracket === ']' || bracket === '}') depth--
    if (depth > MAX_DEPTH) throw new SyntaxError(`nested deeper than ${MAX_DEPTH}`)
  }
}

/** In place of what JSON has no number for, until the text is written. No text of a customer holds it. */
const MARK = randomUUID()
const MARKED = new RegExp(`"${MARK}(NaN|-?Infinity)"`, 'g')

/**
 * The JSON text of a value: `JSON.stringify`, but NaN and the infinities are written as Python
 * writes them, and what JSON cannot hold throws a `TypeError` where `JSON.stringify` leaves it out.
 * A field of an object that is undefined is left out, as everywhere in JavaScript.
 */
export function writeJson(value: unknown): string {
  let marked = false
  const text = JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item === 'number' && !Number.isFinite(item)) {
      marked = true
      return `${MARK}${item}`
    }
    if (typeof item === 'function' || typeof item === 'symbol' || typeof item === 'bigint') {
      throw new TypeError(`a ${typeof item} is not a JSON value`)
    }
    if (item instanceof Map || item instanceof Set) throw new TypeError(`a ${item.constructor.name} is not a JSON value`)
    return item
  }) as string | undefined
  if (text === undefined) throw new TypeError('undefined is not a JSON value')
  return marked ? text.replace(MARKED, '$1') : text
}
