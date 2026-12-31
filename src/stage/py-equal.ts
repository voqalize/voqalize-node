/**
 * Python's `==` of two JSON values: `1` is `true`, the order of keys does not count, and nothing is converted
 * from text. NaN equals NaN here, because Python compares what is in a list or a dict by identity first, and
 * its JSON reader gives the same NaN every time.
 */
export function pyEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (isNumeric(a) && isNumeric(b)) return Number(a) === Number(b) || (Number.isNaN(a) && Number.isNaN(b))
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => pyEqual(item, b[i]))
  }
  const fields = Object.entries(a)
  return (
    fields.length === Object.keys(b).length &&
    fields.every(([key, item]) => Object.hasOwn(b, key) && pyEqual(item, (b as Record<string, unknown>)[key]))
  )
}

const isNumeric = (value: unknown): value is number | boolean => typeof value === 'number' || typeof value === 'boolean'
