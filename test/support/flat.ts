/**
 * Every part of a value, in order, as a flat list: two values are equal when their lists are. For trees that are
 * thousands of levels deep, where `toEqual` calls itself once per level and can use up the stack.
 */
export function flat(value: unknown): unknown[] {
  const parts: unknown[] = []
  const open = [value]
  while (open.length > 0) {
    const next = open.pop()
    if (Array.isArray(next)) {
      parts.push(`a list of ${next.length}`)
      open.push(...next.toReversed())
    } else if (typeof next === 'object' && next !== null && Object.getPrototypeOf(next) === Object.prototype) {
      const keys = Object.keys(next).sort()
      parts.push({ keys })
      open.push(...keys.toReversed().map((key) => (next as Record<string, unknown>)[key]))
    } else parts.push({ value: next })
  }
  return parts
}
