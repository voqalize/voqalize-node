import { attempt } from './safe-text.ts'

/**
 * Whether this is V8's error for a stack that is used up, as by a walk through a value that is nested
 * thousands of levels deep. Any other `RangeError` is somebody's own.
 */
export function outOfStack(error: unknown): boolean {
  return attempt(() => error instanceof RangeError && error.message === 'Maximum call stack size exceeded', false)
}
