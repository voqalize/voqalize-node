/**
 * A Stage Spec as text and as Python's values. A spec's hash depends on how a number was written (`1` or
 * `1.0`), on the order of the keys and on every digit, all of which `JSON.parse` loses. So this reads the
 * text itself, and refuses what Python's reader refuses, in its words and with the line and column. Not
 * exported.
 */

/** What Python holds: its `int` is a bigint here, its `float` a number, its `dict` a `Map` in order. */
export type Py = null | boolean | string | bigint | number | Py[] | PyDict
export type PyDict = Map<string, Py>

/** How many arrays and objects Python's reader takes inside each other. */
const MAX_LEVELS = 201
/** The longest whole number that Python reads. */
const MAX_DIGITS = 4300

const SPACES = /[ \t\r\n]*/y
const NUMBER = /-?(?:0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/y
/** What stands in a string up to the next thing to look at. */
const PLAIN = /[^"\\\0-\x1f]*/y
const HEX = /[0-9a-fA-F]{4}/y
const ESCAPES: Readonly<Record<string, string>> = {
  '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t',
}
const WORDS: readonly (readonly [string, Py])[] = [
  ['true', true], ['false', false], ['null', null], ['NaN', NaN], ['Infinity', Infinity], ['-Infinity', -Infinity],
]

/** Reads a JSON text. Throws a `RangeError` that says what is wrong with it, and where. */
export function parseSpecText(text: string): Py {
  return new Reader(text).read()
}

class Reader {
  readonly #text: string
  #at = 0

  constructor(text: string) {
    this.#text = text
  }

  read(): Py {
    this.#take(SPACES)
    const value = this.#value(0)
    this.#take(SPACES)
    if (this.#at < this.#text.length) this.#fail('trailing characters')
    return value
  }

  #fail(what: string, at = this.#at): never {
    const before = this.#text.slice(0, at).split('\n')
    const column = [...before.at(-1)!].length + (at < this.#text.length ? 1 : 0)
    throw new RangeError(`Invalid JSON: ${what} at line ${before.length} column ${column}`)
  }

  #take(pattern: RegExp): RegExpExecArray | null {
    pattern.lastIndex = this.#at
    const found = pattern.exec(this.#text)
    if (found !== null) this.#at = pattern.lastIndex
    return found
  }

  /** Skips spaces and gives the next character, still to be read. */
  #next(open: string): string {
    this.#take(SPACES)
    return this.#text[this.#at] ?? this.#fail(`EOF while parsing ${open}`)
  }

  #value(level: number): Py {
    const char = this.#text[this.#at]
    if (char === undefined) this.#fail('EOF while parsing a value')
    if (char === '"') return this.#string()
    if (char === '{' || char === '[') {
      if (level === MAX_LEVELS) this.#fail('recursion limit exceeded')
      this.#at++
      return char === '{' ? this.#object(level + 1) : this.#array(level + 1)
    }
    for (const [word, value] of WORDS) {
      if (this.#text.startsWith(word, this.#at)) {
        this.#at += word.length
        return value
      }
    }
    if (char !== '-' && !(char >= '0' && char <= '9')) this.#fail('expected value')
    return this.#number()
  }

  #number(): bigint | number {
    const start = this.#at
    const found = this.#take(NUMBER)
    if (found === null || /[\d.eE]/.test(this.#text[this.#at] ?? '')) this.#fail('invalid number')
    const [digits, fraction, exponent] = found
    if (fraction !== undefined || exponent !== undefined) return Number(digits)
    if (digits.length - (digits.startsWith('-') ? 1 : 0) > MAX_DIGITS) this.#fail('number out of range', start)
    return BigInt(digits)
  }

  #array(level: number): Py[] {
    const out: Py[] = []
    if (this.#next('a list') === ']') {
      this.#at++
      return out
    }
    for (;;) {
      out.push(this.#value(level))
      const char = this.#next('a list')
      if (char !== ',' && char !== ']') this.#fail('expected `,` or `]`')
      this.#at++
      if (char === ']') return out
      if (this.#next('a value') === ']') this.#fail('trailing comma')
    }
  }

  #object(level: number): PyDict {
    const out: PyDict = new Map()
    let char = this.#next('an object')
    if (char === '}') {
      this.#at++
      return out
    }
    for (;;) {
      if (char !== '"') this.#fail('key must be a string')
      const key = this.#string()
      if (this.#next('an object') !== ':') this.#fail('expected `:`')
      this.#at++
      this.#take(SPACES)
      // A key that comes twice keeps its first place and its last value, as in Python.
      out.set(key, this.#value(level))
      char = this.#next('an object')
      if (char !== ',' && char !== '}') this.#fail('expected `,` or `}`')
      this.#at++
      if (char === '}') return out
      char = this.#next('a value')
      if (char === '}') this.#fail('trailing comma')
    }
  }

  #string(): string {
    let out = ''
    this.#at++
    for (;;) {
      const plain = this.#take(PLAIN)![0]
      if (!plain.isWellFormed()) this.#fail('half of a surrogate pair')
      out += plain
      const char = this.#text[this.#at]
      if (char === undefined) this.#fail('EOF while parsing a string')
      if (char === '"') {
        this.#at++
        return out
      }
      if (char !== '\\') this.#fail('control character (\\u0000-\\u001F) found while parsing a string')
      out += this.#escape()
    }
  }

  #escape(): string {
    const char = this.#text[++this.#at]
    if (char === undefined) this.#fail('EOF while parsing a string')
    if (char !== 'u') {
      const meant = ESCAPES[char]
      if (meant === undefined) this.#fail('invalid escape')
      this.#at++
      return meant
    }
    this.#at++
    const first = this.#hex()
    if (first < 0xd800 || first > 0xdfff) return String.fromCharCode(first)
    if (first > 0xdbff) this.#fail('lone leading surrogate in hex escape')
    if (!this.#text.startsWith('\\u', this.#at)) this.#fail('unexpected end of hex escape')
    this.#at += 2
    const second = this.#hex()
    if (second < 0xdc00 || second > 0xdfff) this.#fail('lone leading surrogate in hex escape')
    return String.fromCharCode(first, second)
  }

  #hex(): number {
    const found = this.#take(HEX)
    if (found === null) this.#fail('invalid escape')
    return parseInt(found[0], 16)
  }
}

/**
 * A document that somebody parsed already. It no longer says how a number was written: a whole number up to
 * 2^53 counts as an `int`, every other one as a `float`, and a `bigint` is an `int` of any size.
 */
export function fromDocument(value: unknown, path: readonly string[] = [], holders: readonly object[] = []): Py {
  const fail = (what: string): never => {
    throw new RangeError([path.join('.'), what].filter((part) => part !== '').join(': '))
  }
  if (path.length > MAX_LEVELS) fail('recursion limit exceeded')
  if (value === null || typeof value === 'boolean' || typeof value === 'bigint') return value
  if (typeof value === 'string') return value.isWellFormed() ? value : fail('Input should be a valid string, without half of a surrogate pair')
  if (typeof value === 'number') return Number.isSafeInteger(value) && !Object.is(value, -0) ? BigInt(value) : value
  if (typeof value !== 'object') return fail(`Input should be a JSON value, not ${typeof value}`)
  if (holders.includes(value)) fail('it contains itself')
  const within = [...holders, value]
  const { toJSON } = value as { toJSON?: unknown }
  if (typeof toJSON === 'function') return fromDocument(Reflect.apply(toJSON, value, []), path, within)
  if (Array.isArray(value)) return Array.from(value, (item, i) => fromDocument(item, [...path, String(i)], within))
  // Left out, as `JSON.stringify` leaves it out.
  const entries = Object.entries(value).filter(([, item]) => item !== undefined)
  return new Map(entries.map(([key, item]) => [key, fromDocument(item, [...path, key], within)]))
}

/** The value for JavaScript, where 1.0 is 1 and digits beyond 2^53 are lost. */
export function toDocument(value: Py): unknown {
  if (typeof value === 'bigint') return Number(value)
  if (Array.isArray(value)) return value.map(toDocument)
  return value instanceof Map ? Object.fromEntries(Array.from(value, ([key, item]) => [key, toDocument(item)])) : value
}

/** Python's `==`, for which 1, 1.0 and True are the same, and the order of keys does not count. */
export function pyEqual(a: unknown, b: unknown): boolean {
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, i) => pyEqual(item, b[i]))
  if (a instanceof Map) {
    return b instanceof Map && a.size === b.size && [...a].every(([key, item]) => b.has(key) && pyEqual(item, b.get(key)))
  }
  if (typeof a === 'object' && a !== null) {
    if (typeof b !== 'object' || b === null || Array.isArray(b) || b instanceof Map) return false
    const [left, right] = [Object.entries(a), new Map(Object.entries(b))]
    return left.length === right.size && left.every(([key, item]) => right.has(key) && pyEqual(item, right.get(key)))
  }
  if (typeof a === 'string' || typeof b === 'string' || a === null || b === null) return a === b
  // Between numbers, bigints and booleans JavaScript's loose equality is Python's, and exact.
  return a == b
}

/** Python's `repr` of a float: `1.0`, `1e+16`, `1e-07`. The infinities and NaN as its `json` writes them. */
function floatText(value: number): string {
  if (!Number.isFinite(value)) return String(value)
  const [digits, power] = value.toExponential().split('e') as [string, string]
  const exponent = Number(power)
  if (exponent < -4 || exponent >= 16) {
    return `${digits}e${exponent < 0 ? '-' : '+'}${String(Math.abs(exponent)).padStart(2, '0')}`
  }
  const text = Object.is(value, -0) ? '-0' : String(value)
  return text.includes('.') ? text : `${text}.0`
}

/** Python's `json.dumps(value, ensure_ascii=False)`: on one line without spaces and with sorted keys, or indented by two. */
export function writePy(value: Py, style: 'canonical' | 'indented', margin = '\n'): string {
  if (typeof value === 'bigint') return String(value)
  if (typeof value === 'number') return floatText(value)
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  const isList = Array.isArray(value)
  const inner = `${margin}  `
  const [open, close] = isList ? '[]' : '{}'
  const entries = isList ? [] : [...value]
  if (style === 'canonical') entries.sort(([a], [b]) => byCodePoint(a, b))
  const colon = style === 'canonical' ? ':' : ': '
  const items = isList
    ? value.map((item) => writePy(item, style, inner))
    : entries.map(([key, item]) => `${JSON.stringify(key)}${colon}${writePy(item, style, inner)}`)
  if (items.length === 0 || style === 'canonical') return `${open}${items.join(',')}${close}`
  return `${open}${inner}${items.join(`,${inner}`)}${margin}${close}`
}

/** Python's order of texts. JavaScript's puts an emoji before U+E000 and up. */
export function byCodePoint(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b))
}
