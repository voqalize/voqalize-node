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
  /** What this turn has sent so far. Null when `turnId` is, and in a host that runs a turn in another way. */
  readonly sent: SentSpeech | null
  /**
   * Aborted when the call closes, after its turns were cut and before `onSessionEnd`. For work of the
   * SDK's own that runs beside the turns: `Stage.watch`. It also tells one call from another: ids may be
   * equal. Null outside a call.
   */
  readonly over: AbortController | null
}

/** What one turn has given to the queue of the socket. `VoiceCore` tells by it which of its speech went out. */
export interface SentSpeech {
  /** The ids of its speech, in order. */
  readonly starts: number[]
  /** The `SpeechChunk` objects whose words went, as the brain yielded them, and the speech they went in. */
  readonly words: { readonly chunk: object; readonly speechId: number }[]
}

/**
 * The context of a call that begins. To change one, spread the one that runs: a field that was left out
 * would cut the code inside off from its call.
 */
export function newCall(sessionId: string, agentId: string | null): CallContext {
  return { sessionId, agentId, turnId: null, turn: null, sent: null, over: new AbortController() }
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
