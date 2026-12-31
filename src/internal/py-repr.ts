/** Python's `repr()` of a string, for error messages that must read the same in both SDKs. */
export function pyRepr(text: string): string {
  const quote = text.includes("'") && !text.includes('"') ? '"' : "'"
  let out = quote
  for (const char of text) {
    if (char === '\\' || char === quote) out += `\\${char}`
    else if (char === '\n') out += '\\n'
    else if (char === '\r') out += '\\r'
    else if (char === '\t') out += '\\t'
    else if (char === ' ' || !/[\p{C}\p{Z}]/u.test(char)) out += char
    else out += escaped(char.codePointAt(0)!)
  }
  return out + quote
}

function escaped(code: number): string {
  if (code < 0x100) return `\\x${code.toString(16).padStart(2, '0')}`
  if (code < 0x10000) return `\\u${code.toString(16).padStart(4, '0')}`
  return `\\U${code.toString(16).padStart(8, '0')}`
}

/**
 * Python's `str()` of a JSON value: text as it is, everything else as `pyReprValue`. A field that is undefined
 * is left out, as JSON does.
 */
export function pyStr(value: unknown): string {
  return typeof value === 'string' ? value : pyReprValue(value)
}

/**
 * Python's `repr()` of a JSON value: `{'a': [1, None, True]}`. JavaScript cannot tell 2.0 from 2, so a whole
 * number is written as Python writes an int; from 1e21 on both languages use the same short form. -0 is the float
 * -0.0, since no int of Python has a sign at zero. Only the JSON text `-0` goes wrong: Python reads it as the int 0,
 * and `JSON.parse` gives the same number for it as for `-0.0`.
 */
export function pyReprValue(value: unknown): string {
  const out: string[] = []
  write(value, out)
  return out.join('')
}

/** Adds the pieces of the text to `out`. Joined at each level, a long text at the bottom would be copied by all of them. */
function write(value: unknown, out: string[]): void {
  if (value === null || value === undefined) out.push('None')
  else if (typeof value === 'string') out.push(pyRepr(value))
  else if (typeof value === 'boolean') out.push(value ? 'True' : 'False')
  else if (typeof value === 'number') out.push(numberText(value))
  else if (typeof value !== 'object') out.push(String(value))
  else {
    const isArray = Array.isArray(value)
    out.push(isArray ? '[' : '{')
    let comma = ''
    for (const [key, item] of isArray ? value.entries() : Object.entries(value)) {
      if (!isArray && item === undefined) continue
      out.push(comma)
      if (!isArray) out.push(pyRepr(key as string), ': ')
      write(item, out)
      comma = ', '
    }
    out.push(isArray ? ']' : '}')
  }
}

/** Python's `ascii()` of a JSON value: `pyReprValue` with an escape for every character that is not ASCII. */
export function pyAscii(value: unknown): string {
  return pyReprValue(value).replace(/[^\0-\x7f]/gu, (char) => escaped(char.codePointAt(0)!))
}

function numberText(value: number): string {
  if (Number.isNaN(value)) return 'nan'
  if (!Number.isFinite(value)) return value > 0 ? 'inf' : '-inf'
  // Python changes to the short form below 1e-4, JavaScript below 1e-6, and Python writes two digits of it at least.
  if (value !== 0 && Math.abs(value) < 1e-4) return value.toExponential().replace(/-(\d)$/, '-0$1')
  return Object.is(value, -0) ? '-0.0' : String(value)
}
