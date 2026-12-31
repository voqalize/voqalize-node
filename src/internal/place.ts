/**
 * Where in a value something is, as a chain that leads up to the outermost value. One step down costs one small
 * object at any depth, where a copy of the path costs as much as the path is long: a page can send a megabyte that
 * is almost 2,000 levels deep everywhere.
 */
export interface Place {
  readonly key: string
  readonly up: Place | null
}

/** The keys from the outside to this place. Only for a message: it takes time for every level. */
export function pathTo(place: Place | null): string[] {
  const keys: string[] = []
  for (let at = place; at !== null; at = at.up) keys.push(at.key)
  return keys.reverse()
}
