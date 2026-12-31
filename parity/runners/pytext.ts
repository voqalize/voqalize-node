/**
 * How Python prints a JSON value, for the lines of a brain's conversation (layer 5). Written apart from
 * the SDK's own `pyStr`, which these lines would otherwise test against itself.
 *
 * A JavaScript number that is whole prints as a whole number: it does not remember being `2.0`. One
 * that was read as JSON text (`JsonNumber`) does.
 */
import { pyRepr } from '../../src/internal/py-repr.ts'
import { JsonNumber, JsonObject, stringifyJson, type Json } from './lossless.ts'

/** `repr()` of a float. */
function floatText(n: number): string {
  if (Number.isNaN(n)) return 'nan'
  if (!Number.isFinite(n)) return n > 0 ? 'inf' : '-inf'
  if (Object.is(n, -0)) return '-0.0'
  const size = Math.abs(n)
  const text = size !== 0 && (size < 1e-4 || size >= 1e16) ? n.toExponential() : String(n)
  if (text.includes('e')) return text.replace(/e([+-])(\d)$/, 'e$10$2')
  return text.includes('.') ? text : `${text}.0`
}

const readNumber = ({ source }: JsonNumber): string =>
  /^-?\d+$/.test(source) ? BigInt(source).toString() : floatText(Number(source))
const plainNumber = (n: number): string => (Number.isInteger(n) && !Object.is(n, -0) && Math.abs(n) < 1e21 ? BigInt(n).toString() : floatText(n))

/** The entries of an object, where a repeated key has its last value in its first place, as in a dict. */
function entriesOf(value: object): [string, unknown][] {
  return value instanceof JsonObject ? [...new Map<string, unknown>(value.entries)] : Object.entries(value)
}

function repr(value: unknown): string {
  if (value === null) return 'None'
  if (typeof value === 'boolean') return value ? 'True' : 'False'
  if (typeof value === 'string') return pyRepr(value)
  if (typeof value === 'number') return plainNumber(value)
  if (value instanceof JsonNumber) return readNumber(value)
  if (Array.isArray(value)) return `[${value.map(repr).join(', ')}]`
  if (typeof value === 'object') return `{${entriesOf(value).map(([key, v]) => `${pyRepr(key)}: ${repr(v)}`).join(', ')}}`
  throw new TypeError(`JSON cannot hold ${typeof value}`)
}

/** `str()` of a JSON value. */
export const pyStr = (value: unknown): string => (typeof value === 'string' ? value : repr(value))

/** `json.dumps(value, sort_keys=True)` of a JSON value that was read or is plain JavaScript. */
export function pyDumps(value: unknown): string {
  const read = (v: unknown): Json => {
    if (v instanceof JsonNumber) {
      const text = readNumber(v)
      return new JsonNumber({ nan: 'NaN', inf: 'Infinity', '-inf': '-Infinity' }[text] ?? text)
    }
    if (Array.isArray(v)) return v.map(read)
    if (typeof v === 'object' && v !== null) return new JsonObject(entriesOf(v).map(([key, item]) => [key, read(item)]))
    return v as Json
  }
  return stringifyJson(read(value), { separators: [', ', ': '], ascii: true, sortKeys: true })
}
