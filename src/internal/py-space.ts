/**
 * What Python's `str.isspace` takes for a space. JavaScript's `\s` and `trim()` differ: they take
 * U+FEFF, and leave U+001C to U+001F and U+0085.
 */
const SPACE = '\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000'
const START = new RegExp(`^[${SPACE}]+`)
const NOT_SPACE = new RegExp(`[^${SPACE}]`)

/** Python's `str.strip()`. */
export function pyStrip(text: string): string {
  const rest = text.replace(START, '')
  let end = rest.length
  // Not a pattern that ends in `$`: it takes quadratic time on a long run of spaces inside the text.
  while (end > 0 && !NOT_SPACE.test(rest[end - 1]!)) end--
  return rest.slice(0, end)
}
