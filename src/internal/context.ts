import { AsyncLocalStorage } from 'node:async_hooks'
import type { Turn } from '../events.ts'

/**
 * Which call, and which turn of it, the running code belongs to. Set around every call into the
 * customer's code; it follows their own promises and timers. `sendRtvi` and `reportStep` take the
 * turn from it, and the logger the ids.
 */
export interface CallContext {
  readonly sessionId: string
  /** Null when no token was checked. */
  readonly agentId: string | null
  /** The turn being answered. Null in a callback that answers none (`onRtvi`, `onFinalize`, …). */
  readonly turnId: number | null
  /** That turn's signal and `race`, for the ready-made brains. Null when `turnId` is. */
  readonly turn: Turn | null
}

/**
 * One storage for every copy of this package in the process: a ready-made brain from one copy must
 * see the turn that another copy runs. The number changes when the shape of `CallContext` does.
 */
const KEY = Symbol.for('voqalize.call-context.1')
const shared = globalThis as { [KEY]?: AsyncLocalStorage<CallContext> }
const storage = (shared[KEY] ??= new AsyncLocalStorage<CallContext>())

/** The context of the running code, or null outside a call. */
export function currentCall(): CallContext | null {
  return storage.getStore() ?? null
}

/** Runs `fn`, and everything it starts, inside `context`. */
export function runInCall<T>(context: CallContext, fn: () => T): T {
  return storage.run(context, fn)
}
