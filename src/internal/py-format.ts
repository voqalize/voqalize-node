/**
 * Python's `str.format_map` for fields that are all text, after CPython 3.12: `unicode_format.h` for the
 * fields, `formatter_unicode.c` for what stands behind the colon.
 */
import { pyAscii, pyRepr } from './py-repr.ts'

/** A template that Python's `format_map` refuses. The message holds no value of a field. */
export class FormatError extends Error {
  override readonly name = 'FormatError'
}

type Fields = ReadonlyMap<string, string>

/**
 * The largest width and precision, as in Go. A width can come from the page, as in `{label:{n}}`, and Python writes as
 * many spaces as it asks for.
 */
const MAX_WIDTH = 1_048_576

/**
 * The most padding that all fields of one text may have together, so that a template with many of them does not use
 * up the memory either.
 */
const MAX_PADDING = 1_048_576

/** Python's largest index. More digits than this has are refused. */
const MAX_INTEGER = 2n ** 63n - 1n

/**
 * Python's `template.format_map(fields)`, with conversions, padding and cut-offs. Every field is text,
 * and one that is missing is empty. A width or precision above 1,048,576 is refused, and so is a text with more
 * padding than that in all. Python takes both: approved differences D2 and E1.
 *
 * An attribute, as in `{name.x}`, is always refused: what Python finds there is an object of its own, mostly
 * with an address in memory.
 */
export function formatMap(template: string, fields: ReadonlyMap<string, string>): string {
  try {
    return build(template, fields, 2, { left: MAX_PADDING })
  } catch (error) {
    // Python would write a text longer than any that JavaScript holds.
    if (error instanceof RangeError) throw new FormatError('the text is too long')
    throw error
  }
}

/** How many more characters of padding the text may have. */
interface Padding {
  left: number
}

/** `levels`: how deep a field may still stand in the format of another one. */
function build(template: string, fields: Fields, levels: number, padding: Padding): string {
  if (levels === 0) throw new FormatError('a field stands too deep inside others')
  let out = ''
  let at = 0
  while (at < template.length) {
    const char = template[at]!
    if (char !== '{' && char !== '}') {
      const next = indexOfAny(template, '{}', at)
      out += template.slice(at, next)
      at = next
    } else if (template[at + 1] === char) {
      out += char
      at += 2
    } else if (char === '}' || at + 1 === template.length) {
      throw new FormatError(`a single '${char}'`)
    } else {
      const field = readField(template, at + 1)
      out += render(field, fields, levels, padding)
      at = field.end
    }
  }
  return out
}

interface Field {
  readonly name: string
  readonly conversion: string | null
  readonly spec: string
  /** Where the text behind the field goes on. */
  readonly end: number
}

/** Reads the field whose name begins at `start`. */
function readField(template: string, start: number): Field {
  let at = indexOfAny(template, '{}:![', start)
  while (template[at] === '[') {
    // Anything may stand between the brackets.
    const closed = template.indexOf(']', at)
    at = closed === -1 ? template.length : indexOfAny(template, '{}:![', closed)
  }
  if (at === template.length) throw new FormatError("a '{' that is never closed")
  if (template[at] === '{') throw new FormatError("a '{' in the name of a field")
  const name = template.slice(start, at)
  let conversion: string | null = null
  if (template[at] === '!') {
    if (at + 1 === template.length) throw new FormatError("nothing behind a '!'")
    conversion = String.fromCodePoint(template.codePointAt(at + 1)!)
    at += 1 + conversion.length
    if (at === template.length) throw new FormatError("a '{' that is never closed")
    if (template[at] !== ':' && template[at] !== '}') throw new FormatError("a conversion of more than one character")
  }
  if (template[at] === '}') return { name, conversion, spec: '', end: at + 1 }
  const spec = at + 1
  for (let open = 1; ;) {
    at = indexOfAny(template, '{}', at + 1)
    if (at === template.length) throw new FormatError("a '{' that is never closed")
    open += template[at] === '{' ? 1 : -1
    if (open === 0) return { name, conversion, spec: template.slice(spec, at), end: at + 1 }
  }
}

function render({ name, conversion, spec }: Field, fields: Fields, levels: number, padding: Padding): string {
  let value = lookUp(name, fields)
  if (conversion === 'r') value = pyRepr(value)
  else if (conversion === 'a') value = pyAscii(value)
  else if (conversion !== null && conversion !== 's') throw new FormatError('an unknown conversion')
  return pad(value, spec.includes('{') ? build(spec, fields, levels - 1, padding) : spec, padding)
}

/** The value of `name`, or one character of it: `name[0]`. */
function lookUp(name: string, fields: Fields): string {
  let at = indexOfAny(name, '.[', 0)
  const first = name.slice(0, at)
  if (first === '' || readInteger(first) !== null) throw new FormatError('a field without a name')
  let value = fields.get(first) ?? ''
  while (at < name.length) {
    if (name[at] !== '[') throw new FormatError('an attribute of a field, which is text')
    const closed = name.indexOf(']', at)
    if (closed === -1) throw new FormatError("a '[' that is never closed")
    const index = readInteger(name.slice(at + 1, closed))
    if (index === null) throw new FormatError('an index that is not a number')
    const char = [...value][index]
    if (char === undefined) throw new FormatError('an index behind the end of the text')
    value = char
    at = closed + 1
  }
  return value
}

const SPEC = /^(?:(?<fill>.)(?=[<>^=]))?(?<align>[<>^=])?(?<refused>[ +-]?z?#?)(?<zero>0)?(?<width>\p{Nd}*)(?:(?<point>\.)(?<precision>\p{Nd}*))?s?$/su

/** Python's `format(value, spec)` of a text. */
function pad(value: string, spec: string, padding: Padding): string {
  if (spec === '') return value
  const parts = SPEC.exec(spec)?.groups
  if (parts === undefined) throw new FormatError('a format that text does not take')
  if (parts['refused'] !== '' || parts['align'] === '=') throw new FormatError('a format that only numbers take')
  if (parts['point'] !== undefined && parts['precision'] === '') throw new FormatError("nothing behind a '.'")
  const width = readInteger(parts['width']!) ?? 0
  const precision = readInteger(parts['precision'] ?? '')
  if (width > MAX_WIDTH || (precision ?? 0) > MAX_WIDTH) throw new FormatError('a width or a precision above the limit of 1,048,576 characters')
  let chars = [...value]
  if (precision !== null && precision < chars.length) chars = chars.slice(0, precision)
  const missing = Math.max(width - chars.length, 0)
  padding.left -= missing
  if (padding.left < 0) throw new FormatError('more padding in all than the limit of 1,048,576 characters')
  const fill = parts['fill'] ?? (parts['zero'] === undefined ? ' ' : '0')
  const left = parts['align'] === '>' ? missing : parts['align'] === '^' ? Math.floor(missing / 2) : 0
  return fill.repeat(left) + chars.join('') + fill.repeat(missing - left)
}

/** The whole text as a number, in the digits of any script; null when it is none. */
function readInteger(text: string): number | null {
  if (!/^\p{Nd}+$/u.test(text)) return null
  const digits = text.replace(/[^0-9]/gu, (char) => String(digitValue(char)))
  if (BigInt(digits) > MAX_INTEGER) throw new FormatError('a number with too many digits')
  return Number(digits)
}

/** The digits of a script stand in a row, from its zero on, and where rows touch each has ten. */
function digitValue(char: string): number {
  const code = char.codePointAt(0)!
  let before = 0
  while (/^\p{Nd}$/u.test(String.fromCodePoint(code - before - 1))) before++
  return before % 10
}

/** Where one of `chars` stands first, at or after `from`; the end of the text when none does. */
function indexOfAny(text: string, chars: string, from: number): number {
  let at = from
  while (at < text.length && !chars.includes(text[at]!)) at++
  return at
}
