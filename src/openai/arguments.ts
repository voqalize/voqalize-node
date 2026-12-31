/** The arguments of a function call, read as Python's `json.loads` reads them. */
import { pyRepr } from '../internal/py-repr.ts'
import { readJson } from '../wire/json.ts'

/** Throws with Python's words for a text that is no JSON object. The model reads them and writes the call again. */
export function readArguments(text: string | null): Record<string, unknown> {
  const json = text || '{}'
  let value: unknown
  try {
    value = readJson(json, 'the text of the arguments')
  } catch (error) {
    const reason = whyNoJson(json)
    throw reason === null ? error : new SyntaxError(reason)
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`arguments must be a JSON object, got ${pyRepr(json)}`)
  }
  return value as Record<string, unknown>
}

/** The longest whole number that Python reads. */
const MAX_DIGITS = 4300
const SPACE = /[ \t\n\r]*/y
const PLAIN = /[^"\\\0-\x1f]*/y
const ESCAPE = /\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}(?!$))/y
const WORD = /null|true|false|NaN|-?Infinity/y
const NUMBER = /-?(?:0|[1-9][0-9]*)((?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/y

/** What Python says about a text that is not JSON, and where. Null when it finds nothing wrong. */
function whyNoJson(text: string): string | null {
  let at = 0
  /** Goes over what the pattern matches here. */
  const skip = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = at
    const match = pattern.exec(text)
    if (match !== null) at = pattern.lastIndex
    return match
  }
  const wrong = (what: string, where = at): string => {
    const before = text.slice(0, where)
    const line = before.lastIndexOf('\n') + 1
    // Python counts code points.
    return `${what}: line ${before.split('\n').length} column ${[...before.slice(line)].length + 1} (char ${[...before].length})`
  }
  const string = (): string | null => {
    const start = at++
    for (;;) {
      skip(PLAIN)
      if (text[at] === '"') return at++, null
      if (at === text.length || (text[at] === '\\' && at + 1 === text.length)) return wrong('Unterminated string starting at', start)
      if (text[at] !== '\\') return wrong('Invalid control character at')
      if (skip(ESCAPE) !== null) continue
      return text[at + 1] === 'u' ? wrong('Invalid \\uXXXX escape', at + 1) : wrong('Invalid \\escape')
    }
  }

  if (text.startsWith('\ufeff')) return wrong('Unexpected UTF-8 BOM (decode using utf-8-sig)')
  /** The brackets that wait for their end. */
  const open: string[] = []
  for (;;) {
    // A value, or the end of an empty list or object.
    skip(SPACE)
    const first = text[at]
    if (first === '{' || first === '[') {
      at++
      skip(SPACE)
      const end = first === '{' ? '}' : ']'
      if (text[at] !== end) {
        open.push(end)
        if (first === '[') continue
        const reason = name()
        if (reason !== null) return reason
        continue
      }
      at++
    } else if (first === '"') {
      const reason = string()
      if (reason !== null) return reason
    } else if (skip(WORD) === null) {
      const number = skip(NUMBER)
      if (number === null) return wrong('Expecting value')
      const digits = number[0].replace('-', '').length
      if (number[1] === '' && digits > MAX_DIGITS) {
        return `Exceeds the limit (${MAX_DIGITS} digits) for integer string conversion: value has ${digits} digits; use sys.set_int_max_str_digits() to increase the limit`
      }
    }
    // What may follow it.
    for (;;) {
      skip(SPACE)
      const end = open.at(-1)
      if (end === undefined) return at === text.length ? null : wrong('Extra data')
      if (text[at] !== end) break
      at++
      open.pop()
    }
    if (text[at] !== ',') return wrong("Expecting ',' delimiter")
    at++
    if (open.at(-1) === '}') {
      const reason = name()
      if (reason !== null) return reason
    }
  }

  /** The name of a field, and its colon. */
  function name(): string | null {
    skip(SPACE)
    if (text[at] !== '"') return wrong('Expecting property name enclosed in double quotes')
    const reason = string()
    if (reason !== null) return reason
    skip(SPACE)
    if (text[at] !== ':') return wrong("Expecting ':' delimiter")
    at++
    return null
  }
}
