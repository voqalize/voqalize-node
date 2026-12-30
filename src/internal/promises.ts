/**
 * For a promise the SDK gives away: if the caller forgets to wait for it, its failure must not end
 * the process. Who does wait still gets the failure.
 */
export function handled<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => {})
  return promise
}
