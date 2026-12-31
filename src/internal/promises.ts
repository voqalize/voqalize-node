import { types } from 'node:util'
import { log } from './logger.ts'

/**
 * For a promise the SDK gives away: if the caller forgets to wait for it, its failure must not end
 * the process. Who does wait still gets the failure.
 */
export function handled<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => {})
  return promise
}

/**
 * Whether a customer gave a promise where the SDK needs the value at once. TypeScript refuses that,
 * plain JavaScript does not. The promise is then taken care of: nobody else waits for it, and a
 * rejection that nobody handles ends the process. `what` names it in the log.
 */
export function isStrayPromise(value: unknown, what: string): boolean {
  const failed = (error: unknown): void => log.error(`${what} gave a promise, which failed`, error)
  if (types.isPromise(value)) {
    // Not `value.then`: that may be anything.
    Promise.prototype.then.call(value, undefined, failed)
    return true
  }
  if (typeof value !== 'object' || value === null) return false
  try {
    if (typeof (value as { then?: unknown }).then !== 'function') return false
  } catch {
    return false // whatever it is, it is no promise
  }
  // `resolve` calls its `then`, and turns what that throws into a rejection.
  new Promise((resolve) => resolve(value)).catch(failed)
  return true
}

/**
 * Whether a value is a promise, which then cannot end the process when it fails: nobody else may wait for it. An
 * object with a `then` of its own is left alone, since a query of a database library may only run once that is called.
 */
export function catchPromise(value: unknown): boolean {
  if (!types.isPromise(value)) return false
  // Not `value.catch`: that may be anything.
  Promise.prototype.then.call(value, undefined, () => {})
  return true
}

/** Throws when an option, or an entry of one that is a list, is a promise. `who` is the function that takes them. */
export function refusePromises(options: object, who: string): void {
  // All of them, before it throws: a second one must not stay behind.
  const stray = Object.entries(options).flatMap(([name, value]: [string, unknown]) => {
    const given: unknown[] = Array.isArray(value) ? value : [value]
    return given.filter((each) => isStrayPromise(each, `${who}: ${name}`)).map(() => name)
  })
  if (stray.length > 0) throw new TypeError(`${who}: ${stray[0]} must be the value itself, not a promise of it`)
}
