/**
 * JSON as Python's `json` reads and writes it, for the two texts that the wire passes on as they
 * are: `init` and `data`. What they hold can be private, so no error here quotes it, and none
 * carries the engine's own error, which does.
 */
import { randomUUID } from 'node:crypto'
import { guarded, isTextTooDeep, MAX_LEVELS, outOfStack, tooDeep } from '../internal/depth.ts'

/** The longest whole number that Python reads. */
const MAX_DIGITS = 4300

/**
 * A string, a number or one of the three words that only Python reads. The string comes first, so
 * that nothing inside one is taken for a word, and an open one runs to the end of the text.
 */
const TOKENS = /"[^"\\]*(?:\\.[^"\\]*)*(?:"|\\?$)|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|-?Infinity|NaN/gs

/** In place of a NaN while a text is read. No text of a customer holds it. */
const NAN = randomUUID()

/**
 * The value of a JSON text. Throws a `SyntaxError` for a text that Python refuses too, and a
 * `TooDeepError` for one with more than 2,000 arrays and objects inside each other, where Python
 * takes some thousands more. `what` names the text in its message.
 */
export function readJson(text: string, what = 'the text'): unknown {
  return guarded(what, () => {
    if (isTextTooDeep(text)) throw tooDeep(what)
    if (text.length > MAX_DIGITS && hasLongRun(text)) checkDigits(text, what)
    const wrong = (): SyntaxError => new SyntaxError(`${what} is not valid JSON`)
    try {
      return JSON.parse(text)
    } catch (error) {
      if (outOfStack(error)) throw error
      // Only now, because these are rare: Python also reads NaN, Infinity and -Infinity.
      if (!/NaN|Infinity/.test(text)) throw wrong()
    }
    try {
      // First as a number, which cannot be the name of a field as a string can.
      const value: unknown = JSON.parse(withoutWords(text, '1e9999'))
      return text.includes('NaN') ? withNaN(JSON.parse(withoutWords(text, `"${NAN}"`))) : value
    } catch (error) {
      throw outOfStack(error) ? error : wrong()
    }
  })
}

/** The text with something that JSON has in place of each word that only Python reads. */
function withoutWords(text: string, nan: string): string {
  // Each word becomes a number too large for JavaScript, with spaces around it so that it joins nothing.
  return text.replace(TOKENS, (token) => {
    if (token === 'NaN') return ` ${nan} `
    if (token === 'Infinity') return ' 1e9999 '
    return token === '-Infinity' ? ' -1e9999 ' : token
  })
}

/** Puts NaN back. A reviver of `JSON.parse` would take stack for each level. */
function withNaN(value: unknown): unknown {
  if (value === NAN) return NaN
  const open = [value]
  while (open.length > 0) {
    const holder = open.pop() as Record<string, unknown> | null
    if (typeof holder !== 'object' || holder === null) continue
    for (const key of Object.keys(holder)) {
      if (holder[key] === NAN) holder[key] = NaN
      else open.push(holder[key])
    }
  }
  return value
}

/**
 * Whether the field of this name, in the object that a good JSON text holds, is written as a whole
 * number. One of more than 308 digits is infinite in JavaScript and a number in Python.
 */
export function isWholeNumber(text: string, field: string): boolean {
  let levels = 0
  let isNext = false
  let isWhole = false
  // A string with a colon behind it is a name, and what comes after that is its value. The last one counts.
  for (const [token] of text.matchAll(/"[^"\\]*(?:\\.[^"\\]*)*"(?:\s*:)?|[[\]{}]|[^\s"[\]{},:]+/gs)) {
    if (isNext) isWhole = /^-?\d+$/.test(token)
    isNext = levels === 1 && token.endsWith(':') && JSON.parse(token.slice(0, -1)) === field
    if (token === '[' || token === '{') levels++
    else if (token === ']' || token === '}') levels--
  }
  return isWhole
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

function checkDigits(text: string, what: string): void {
  for (const [token] of text.matchAll(TOKENS)) {
    if (/^-?\d+$/.test(token) && token.length - (token.startsWith('-') ? 1 : 0) > MAX_DIGITS) {
      throw new SyntaxError(`${what} has a whole number of more than ${MAX_DIGITS} digits`)
    }
  }
}

/**
 * The JSON text of a value: `JSON.stringify`, but NaN and the infinities are written as Python
 * writes them, and what JSON cannot hold throws a `TypeError` where `JSON.stringify` leaves it out.
 * A field of an object that is undefined is left out, as everywhere in JavaScript. More than 2,000
 * arrays and objects inside each other throw a `TooDeepError`. `what` names the value in the messages.
 *
 * It is not `JSON.stringify` itself, which takes stack for each level once it has to look at every item.
 */
export function writeJson(value: unknown, what = 'the value'): string {
  return guarded(what, () => {
    const open: Open[] = []
    const within = new Set<object>()
    let text = ''
    /** Writes `before` and the item, or only the start of one that holds others. False when it is undefined. */
    const put = (before: string, raw: unknown, key: string): boolean => {
      const item = plain(raw, key)
      if (item === undefined) return false
      text += before
      if (typeof item === 'number') text += String(Object.is(item, -0) ? 0 : item)
      else if (typeof item === 'function' || typeof item === 'symbol' || typeof item === 'bigint') {
        throw new TypeError(`${what} holds a ${typeof item}, which is not a JSON value`)
      } else if (typeof item !== 'object' || item === null || isRawJson(item)) text += JSON.stringify(item)
      else if (item instanceof Map || item instanceof Set) {
        throw new TypeError(`${what} holds a ${item.constructor.name}, which is not a JSON value`)
      } else {
        if (within.has(item)) throw new TypeError(`${what} contains itself`)
        if (open.length === MAX_LEVELS) throw tooDeep(what)
        within.add(item)
        const isArray = Array.isArray(item)
        const keys = isArray ? null : Object.keys(item)
        open.push({ holder: item as Open['holder'], keys, length: keys === null ? (item as unknown[]).length : keys.length, next: 0, comma: '' })
        text += isArray ? '[' : '{'
      }
      return true
    }
    if (!put('', value, '')) throw new TypeError(`${what} is undefined, which is not a JSON value`)
    while (open.length > 0) {
      const top = open[open.length - 1]!
      if (top.next === top.length) {
        text += top.keys === null ? ']' : '}'
        within.delete(top.holder)
        open.pop()
        continue
      }
      const at = top.next++
      const key = top.keys === null ? String(at) : top.keys[at]!
      const before = top.keys === null ? top.comma : `${top.comma}${JSON.stringify(key)}:`
      if (put(before, top.holder[key], key)) top.comma = ','
      else if (top.keys === null) {
        text += `${before}null`
        top.comma = ','
      }
    }
    return text
  })
}

/** An array or an object that is being written; `keys` is null for an array. */
interface Open {
  readonly holder: Record<string, unknown>
  readonly keys: readonly string[] | null
  readonly length: number
  next: number
  comma: string
}

/** What `JSON.stringify` writes for a value: the result of its `toJSON`, and what is in a `new Number(1)`. */
function plain(value: unknown, key: string): unknown {
  let item = value
  if ((typeof item === 'object' && item !== null) || typeof item === 'function' || typeof item === 'bigint') {
    const { toJSON } = item as { toJSON?: unknown }
    if (typeof toJSON === 'function') item = Reflect.apply(toJSON, item, [key])
  }
  if (item instanceof Number) return Number(item)
  if (item instanceof String) return String(item)
  return item instanceof Boolean || item instanceof BigInt ? item.valueOf() : item
}

/** What `JSON.rawJSON` made, which TypeScript does not know yet. */
const { isRawJSON: isRawJson } = JSON as unknown as { isRawJSON: (value: unknown) => boolean }
