/**
 * The body of everything that is declared and not written yet. The interface lister finds the call
 * by this name and marks the item a stub, so the bench cannot count it as done.
 */
export function notImplemented(name: string, phase: 1 | 2 | 3): never {
  throw new Error(`${name} is not implemented yet: it comes in phase ${phase}`)
}
