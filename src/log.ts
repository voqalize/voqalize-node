import { notImplemented } from './internal/not-implemented.ts'

/**
 * Sets what the SDK writes to its log. It affects the SDK's own lines only, never your logger.
 * With `jsonLogs`, each line is one JSON object with `session_id` and `agent_id`, the names that
 * Voqalize's own logs use.
 */
export function configureLogging(
  _options: {
    /** The least serious line to write. `'INFO'` by default. What callers say is at `'DEBUG'`. */
    readonly level?: 'TRACE' | 'DEBUG' | 'INFO' | 'SUCCESS' | 'WARNING' | 'ERROR' | 'CRITICAL' | undefined
    /** One JSON object per line. False by default. */
    readonly jsonLogs?: boolean | undefined
  } = {},
): void {
  notImplemented('configureLogging', 1)
}

/**
 * Runs `fn` so that every line the SDK logs in it, and in what it starts, carries the call's ids.
 * Your callbacks already run like this; use it for work on a call that begins elsewhere.
 */
export function sessionContext<T>(
  _sessionId: string,
  _fn: () => T,
  _options: { readonly agentId?: string | undefined } = {},
): T {
  return notImplemented('sessionContext', 1)
}
