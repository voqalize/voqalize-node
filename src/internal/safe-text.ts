/**
 * Text of what somebody threw. JavaScript lets anything be thrown, and a getter, a symbol for a name
 * or a proxy makes even reading it throw. What happens here is on the way to a log line or a frame,
 * where a second error would be nobody's, and end the process.
 */
import { inspect } from 'node:util'

/** What Python's `traceback` writes for an exception that cannot be printed. */
export const UNPRINTABLE = '<exception str() failed>'

/** What `read` returns, or `instead` when it throws. */
export function attempt<T>(read: () => T, instead: T): T {
  try {
    return read()
  } catch {
    return instead
  }
}

/** `instanceof`, which a proxy can make throw. */
export function isA<T>(value: unknown, kind: abstract new (...args: never[]) => T): value is T {
  return attempt(() => value instanceof kind, false)
}

/** Python's `str(exc)`: the message of an error, and anything else as text. */
export function errorMessage(error: unknown): string {
  return attempt(() => String(error instanceof Error ? error.message : error), 'unknown error')
}

/** Whether a wait was stopped, by the name that every such error has. */
export const isAbortError = (error: unknown): error is Error =>
  attempt(() => error instanceof Error && error.name === 'AbortError', false)

/** One error as text: its stack, or as much of it as can be read. */
export function stackOf(error: unknown): string {
  if (typeof error === 'string') return error
  if (!isA(error, Error)) return attempt(() => inspect(error, { depth: 6 }), UNPRINTABLE)
  return attempt(() => String(error.stack || String(error)), null) ?? attempt(() => String(error), UNPRINTABLE)
}

/** An object literal, also one of another realm. */
export function isPlain(value: object): boolean {
  const kind: unknown = Object.getPrototypeOf(value)
  return kind === null || Object.getPrototypeOf(kind) === null
}
