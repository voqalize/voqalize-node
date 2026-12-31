/**
 * The result of a tool as the text that the model reads: what `pydantic_core.to_json(response, fallback=str)` writes.
 *
 * JavaScript has values that Python has not. Each is written as its nearest one there:
 *
 * | value | text |
 * |---|---|
 * | a whole number | as Python's int, `-0` as the float `-0.0` |
 * | `NaN`, `Infinity` | `NaN`, `Infinity` |
 * | `bigint` | a whole number |
 * | `Date` | a datetime in UTC, with microseconds unless they are zero |
 * | `Map` | an object; a key that is no text becomes its text |
 * | `Set`, an iterator, a typed array | a list |
 * | bytes: `Uint8Array`, `ArrayBuffer` | their text |
 * | an object with `toJSON` | what that returns |
 * | another object | its own fields |
 * | an `Error` | its message |
 * | a function, a symbol, an object of a class that shows no fields | its text |
 * | `undefined` | null, and no field at all in an object |
 *
 * Python fails the turn for what it cannot write. Here the turn goes on (approved), and only the odd piece changes:
 *
 * | value | text |
 * |---|---|
 * | half an emoji, bytes that are no UTF-8 | U+FFFD in their place |
 * | what `Walk` leaves out: circles, too many values or levels, what throws | `[left out: …]`, which says why |
 */
import { pyStr } from '../internal/py-repr.ts'
import { attempt, errorMessage, isA, isPlain } from '../internal/safe-text.ts'
import { fieldsOf, functionText, textOf, Walk } from '../voice/tool-result.ts'

export type TextWalk = Walk<string | undefined>
export const textWalk = (): TextWalk => new Walk<string | undefined>(quoted, 0)

/** Never throws, and what it gives can stand in any request. `walk` then knows what was left out. */
export function writeOutput(response: Readonly<Record<string, unknown>>, walk = textWalk()): string {
  return write(response, '', walk)!
}

/** Undefined for undefined. */
const write = (value: unknown, key: string, walk: TextWalk): string | undefined => walk.value(value, () => read(unboxed(value), key, walk))

function read(value: unknown, key: string, walk: TextWalk): string | undefined {
  switch (typeof value) {
    case 'undefined': return undefined
    case 'string': return walk.text(value)
    case 'number': return numberText(value)
    case 'boolean': return String(value)
    case 'bigint': return walk.measured(String(value), (digits) => digits)
    case 'symbol': return walk.text(String(value))
    case 'function': return walk.text(functionText(value))
  }
  if (value === null) return 'null'
  if (isRawJson(value)) return walk.measured(JSON.stringify(value), (json) => json)
  if (value instanceof Date) return walk.text(dateText(value))
  if (value instanceof ArrayBuffer || value instanceof Uint8Array) return walk.bytes(value)
  if (isA(value, Error)) return walk.text(errorMessage(value))
  const { toJSON } = value as { toJSON?: unknown }
  const shown: unknown = typeof toJSON === 'function' ? Reflect.apply(toJSON, value, [key]) : value
  return typeof shown === 'object' && shown !== null ? walk.into(shown, () => inside(shown, walk)) : read(unboxed(shown), key, walk)
}

function inside(value: object, walk: TextWalk): string | undefined {
  const object = (entries: Iterable<readonly [unknown, unknown]>): string => {
    const fields = walk.fields(entries, keyText, (item, name) => write(item, name, walk))
    return `{${fields.filter(([, text]) => text !== undefined).map(([name, text]) => `${quoted(name)}:${text}`).join(',')}}`
  }
  if (value instanceof Map) return object(value)
  if (typeof (value as Partial<Iterable<unknown>>)[Symbol.iterator] === 'function') {
    return `[${walk.list(value as Iterable<unknown>, (item, i) => write(item, String(i), walk) ?? 'null').join(',')}]`
  }
  // One that keeps everything to itself, such as a Promise. `{}` would say that it is empty.
  if (Object.keys(value).length === 0 && !isPlain(value)) return walk.text(textOf(value))
  return object(fieldsOf(value))
}

/** What is in a `new Number(1)`. */
const unboxed = (value: unknown): unknown =>
  attempt<unknown>(() => (value instanceof Number || value instanceof String || value instanceof Boolean || value instanceof BigInt ? value.valueOf() : value), value)

/** The name of a field, for a key of a `Map`. */
function keyText(key: unknown): string {
  if (key === null || key === undefined) return 'None'
  // Python writes a key as `str` does, `1e-05`, and a value as `0.00001`.
  if (typeof key === 'number') return pyStr(key)
  // A proxy or a date of the developer's may throw, and `textOf` then says so. The other fields stay.
  return attempt(() => (key instanceof Date ? dateText(key) : null), null) ?? textOf(key)
}

function numberText(value: number): string {
  if (Object.is(value, -0)) return '-0.0'
  // pydantic changes to the short form below 1e-5, JavaScript below 1e-6.
  return value !== 0 && Math.abs(value) < 1e-5 ? value.toExponential() : String(value)
}

/** `2026-01-02T03:04:05.678000Z`. */
function dateText(date: Date): string {
  return Number.isNaN(date.getTime()) ? String(date) : date.toISOString().replace(/\.000Z$/, 'Z').replace(/(\.\d{3})Z$/, '$1000Z')
}

/** An API refuses half an emoji, which JavaScript makes easily: `text.slice(0, 80)`. */
const quoted = (text: string): string => JSON.stringify(text.toWellFormed())

/** What `JSON.rawJSON` made, which TypeScript does not know yet. */
const { isRawJSON: isRawJson } = JSON as unknown as { isRawJSON: (value: unknown) => boolean }
