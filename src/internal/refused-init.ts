/**
 * Marks an error that says why a call's `init` cannot be used. Such a call can never begin, so the
 * runner closes it. A mark and not a class: one is a `TypeError`, the other a `MalformedFrameError`.
 */
const marked = new WeakSet<Error>()

export function refusedInit<E extends Error>(error: E): E {
  marked.add(error)
  return error
}

export const isRefusedInit = (error: unknown): error is Error => marked.has(error as Error)
