/**
 * Marks what `defineAction` and `defineEvent` return, with its place in the order of declaration.
 * `voqalize types` finds them by it: a module gives its exports in alphabetical order. Symbols and
 * counter are shared by every copy of the package, because the command and the brain may load two.
 */
const PLACE = Symbol.for('voqalize.declared.1')
const shared = globalThis as { [PLACE]?: number }

export function declared<T extends object>(definition: T): T {
  shared[PLACE] = (shared[PLACE] ?? 0) + 1
  return Object.defineProperty(definition, PLACE, { value: shared[PLACE] })
}

/** The place of a definition among all of them, or null for any other value. */
export function placeOf(value: unknown): number | null {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return null
  const place = (value as { [PLACE]?: unknown })[PLACE]
  return typeof place === 'number' ? place : null
}
