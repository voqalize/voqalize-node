/**
 * JSON without losses, for case files and results.
 *
 * `JSON.parse` damages what the cases hold, even with its source-text access: it rounds 2^64-1 and
 * 9007199254740993 (the source text helps there), but it also drops a repeated key, moves
 * number-like keys to the front ({"b":1,"10":2,"2":3} comes back as 2, 10, b) and refuses the bare
 * NaN and Infinity Python writes. So this reads JSON into its own tree, which keeps all of it.
 *
 * What a runner hands to the SDK is `toPlain(tree)`: ordinary JavaScript values, as an app would
 * have them. There, and only there, numbers beyond 2^53 are rounded (approved difference 4) and
 * number-like keys move. Ids on the wire are the exception: they go in as bigint, with `toBigInt`.
 */

/** A number as it was written. `source` is the exact text, `NaN`, `Infinity` and `-Infinity` included. */
export class JsonNumber {
  readonly source: string
  constructor(source: string) {
    this.source = source
  }
}

/** An object as it was written: every entry, in order, repeated keys included. */
export class JsonObject {
  readonly entries: [string, Json][]
  constructor(entries: [string, Json][] = []) {
    this.entries = entries
  }
  /** The value of `key`; the last one when it is repeated, as in Python and JavaScript. */
  get(key: string): Json | undefined {
    return this.entries.findLast(([k]) => k === key)?.[1]
  }
  has(key: string): boolean {
    return this.entries.some(([k]) => k === key)
  }
}

export type Json = null | boolean | string | JsonNumber | Json[] | JsonObject

// ─── Reading ──────────────────────────────────────────────────────────────────

const SPACE = /[ \t\n\r]*/y
const NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|NaN|-?Infinity/y
const QUOTE_OR_ESCAPE = /["\\]/g
const WORDS: readonly [string, Json][] = [['null', null], ['true', true], ['false', false]]

/** Reads JSON text as Python's `json.loads` accepts it (bare NaN and Infinity too). */
export function parseJson(text: string): Json {
  let at = 0

  const fail = (what: string): never => {
    throw new SyntaxError(`${what} at position ${at} of the JSON text`)
  }
  const match = (re: RegExp): string | null => {
    re.lastIndex = at
    const found = re.exec(text)?.[0] ?? null
    if (found !== null) at += found.length
    return found
  }
  const take = (char: string): boolean => {
    match(SPACE)
    if (text[at] !== char) return false
    at++
    return true
  }
  const string = (): string => {
    match(SPACE)
    if (text[at] !== '"') fail('expected a string')
    // Found by scanning: one regular expression for all of a string overflows the stack at some MB.
    let end = at + 1
    while (true) {
      QUOTE_OR_ESCAPE.lastIndex = end
      const found = QUOTE_OR_ESCAPE.exec(text)
      if (found === null) return fail('unterminated string')
      end = found.index + 1
      if (found[0] === '"') break
      end++ // whatever the backslash escapes
    }
    const literal = text.slice(at, end)
    at = end
    return JSON.parse(literal) as string // escapes and control characters: the engine's own rules
  }
  const value = (): Json => {
    match(SPACE)
    if (take('{')) {
      const entries: [string, Json][] = []
      if (take('}')) return new JsonObject(entries)
      do {
        const key = string()
        if (!take(':')) fail('expected ":"')
        entries.push([key, value()])
      } while (take(','))
      if (!take('}')) fail('expected "," or "}"')
      return new JsonObject(entries)
    }
    if (take('[')) {
      const items: Json[] = []
      if (take(']')) return items
      do items.push(value())
      while (take(','))
      if (!take(']')) fail('expected "," or "]"')
      return items
    }
    if (text[at] === '"') return string()
    for (const [word, meaning] of WORDS) {
      if (text.startsWith(word, at)) {
        at += word.length
        return meaning
      }
    }
    return new JsonNumber(match(NUMBER) ?? fail('expected a value'))
  }

  const result = value()
  match(SPACE)
  if (at !== text.length) fail('unexpected text')
  return result
}

// ─── To JavaScript values ─────────────────────────────────────────────────────

/** The value as ordinary JavaScript, as an app would hold it. Rounds numbers beyond 2^53. */
export function toPlain(json: Json): unknown {
  if (json instanceof JsonNumber) return Number(json.source)
  if (Array.isArray(json)) return json.map(toPlain)
  if (json instanceof JsonObject) {
    const out: Record<string, unknown> = {}
    for (const [key, value] of json.entries) define(out, key, toPlain(value))
    return out
  }
  return json
}

/** Sets an own property, whatever its name (`__proto__` as well). */
export function define(target: object, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true })
}

/** A whole number at full size, for a 64-bit wire field. */
export function toBigInt(json: Json): bigint {
  if (!(json instanceof JsonNumber) || !/^-?[0-9]+$/.test(json.source)) {
    throw new TypeError(`expected a whole number, got ${stringifyJson(json)}`)
  }
  return BigInt(json.source)
}

// ─── Writing ──────────────────────────────────────────────────────────────────

export interface WriteOptions {
  /** Spaces per level; 0 (the default) writes one line. */
  indent?: number
  /** What goes between entries and after a key on one line. `[',', ':']` by default. */
  separators?: readonly [string, string]
  /** Write object keys in code point order, as Python's `sort_keys`. */
  sortKeys?: boolean
  /** Escape everything outside ASCII, as Python's `ensure_ascii`. */
  ascii?: boolean
}

/**
 * Writes a lossless tree, a JavaScript value, or one inside the other. Refuses what JSON cannot
 * hold (undefined, functions, a Map), instead of dropping it as `JSON.stringify` does.
 *
 * A JavaScript number is written as Python writes the same float or int where the two can be told
 * apart: `-0.0`, `1e-07`, `NaN`. `2` stays `2`: a JavaScript number does not remember being `2.0`.
 */
export function stringifyJson(value: unknown, options: WriteOptions = {}): string {
  const { indent = 0, sortKeys = false, ascii = false } = options
  const [comma, colon] = indent > 0 ? [',', ': '] : (options.separators ?? [',', ':'])

  const text = (s: string): string => {
    const quoted = JSON.stringify(s)
    if (!ascii) return quoted
    return quoted.replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
  }
  const block = (open: string, close: string, items: string[], level: number): string => {
    if (items.length === 0) return open + close
    if (indent === 0) return open + items.join(comma) + close
    const pad = '\n' + ' '.repeat(indent * (level + 1))
    return open + pad + items.join(comma + pad) + '\n' + ' '.repeat(indent * level) + close
  }
  const write = (v: unknown, level: number): string => {
    if (v === null || typeof v === 'boolean') return String(v)
    if (typeof v === 'string') return text(v)
    if (typeof v === 'number') return numberText(v)
    if (typeof v === 'bigint') return v.toString()
    if (v instanceof JsonNumber) return v.source
    if (Array.isArray(v)) return block('[', ']', v.map((item) => write(item, level + 1)), level)
    let entries: [string, unknown][] | undefined
    if (v instanceof JsonObject) entries = [...v.entries]
    else if (typeof v === 'object' && isPlain(v)) entries = Object.entries(v)
    if (entries === undefined) throw new TypeError(`JSON cannot hold ${describe(v)}`)
    if (sortKeys) entries.sort(([a], [b]) => compareCodePoints(a, b))
    return block('{', '}', entries.map(([k, item]) => text(k) + colon + write(item, level + 1)), level)
  }
  return write(value, 0)
}

function isPlain(v: object): boolean {
  const proto: unknown = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

function describe(v: unknown): string {
  return typeof v === 'object' && v !== null ? `a ${v.constructor.name}` : typeof v
}

/**
 * Text in code point order, as Python compares it. JavaScript's own order is by UTF-16 unit. Lone
 * surrogates have their own place, so this cannot go through UTF-8, which has no form for them.
 */
export function compareCodePoints(a: string, b: string): number {
  let i = 0
  while (i < a.length && i < b.length && a.charCodeAt(i) === b.charCodeAt(i)) i++
  // Inside a pair whose first half is the same, the whole character decides.
  const start = i > 0 && isHighSurrogate(a.charCodeAt(i - 1)) ? i - 1 : i
  for (const at of [start, i]) {
    const difference = (a.codePointAt(at) ?? -1) - (b.codePointAt(at) ?? -1)
    if (difference !== 0) return Math.sign(difference)
  }
  return 0
}

const isHighSurrogate = (unit: number): boolean => unit >= 0xd800 && unit <= 0xdbff

function numberText(n: number): string {
  if (Object.is(n, -0)) return '-0.0'
  // Below 0.0001 Python writes an exponent, JavaScript only below 0.000001. Python's has two digits.
  const text = n !== 0 && Math.abs(n) < 1e-4 ? n.toExponential() : String(n)
  return text.replace(/e([+-])(\d)$/, 'e$10$2')
}

// ─── Bytes, written as hex ────────────────────────────────────────────────────

export const toHex = (data: Uint8Array): string => Buffer.from(data).toString('hex')

/** Refuses what is not hex; `Buffer.from` would stop at it silently. */
export function fromHex(hex: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2})*$/i.test(hex)) throw new TypeError(`not hex: ${JSON.stringify(hex)}`)
  return Buffer.from(hex, 'hex')
}
