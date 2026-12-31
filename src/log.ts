import { currentCall, runInCall } from './internal/context.ts'
import { errorText, setLogSink, writeLine, type LogRecord } from './internal/logger.ts'
import { pyRepr } from './internal/py-repr.ts'
import { isA } from './internal/safe-text.ts'
import { systemClock } from './internal/system-clock.ts'

/** Python's levels, loguru's numbers. The SDK writes DEBUG, INFO, WARNING and ERROR. */
const LEVELS = { TRACE: 5, DEBUG: 10, INFO: 20, SUCCESS: 25, WARNING: 30, ERROR: 40, CRITICAL: 50 }

/**
 * Sets what the SDK writes to its log. It affects the SDK's own lines only, never your logger.
 * With `jsonLogs`, each line is one JSON object with `session_id` and `agent_id`, the names that
 * Voqalize's own logs use.
 */
export function configureLogging(
  options: {
    /** The least serious line to write. `'INFO'` by default. What callers say is at `'DEBUG'`. */
    readonly level?: 'TRACE' | 'DEBUG' | 'INFO' | 'SUCCESS' | 'WARNING' | 'ERROR' | 'CRITICAL' | undefined
    /** One JSON object per line. False by default. */
    readonly jsonLogs?: boolean | undefined
  } = {},
): void {
  const { level = 'INFO', jsonLogs = false } = options
  if (!Object.hasOwn(LEVELS, level)) throw new RangeError(`Level ${pyRepr(String(level))} does not exist`)
  const least = LEVELS[level]
  const format = jsonLogs ? asJson : asText
  if (!jsonLogs) outside = '-'
  setLogSink((record) => {
    if (LEVELS[record.level] >= least) writeLine(format(record, new Date(systemClock.wall())))
  })
}

function asText({ level, message, error, call }: LogRecord, time: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0')
  const clock = `${two(time.getHours())}:${two(time.getMinutes())}:${two(time.getSeconds())}.${String(time.getMilliseconds()).padStart(3, '0')}`
  const more = error === undefined ? '' : `\n${errorText(error)}`
  return `${clock} ${level.padEnd(8)} ${call?.sessionId ?? '-'} ${message}${more}`
}

/**
 * The id in a JSON line outside any call. There is none, as in Python, where one appears once
 * `configureLogging` was called for text before: loguru keeps what that call gave it.
 */
let outside: string | undefined

/** The names are those of Voqalize's own logs, so that one search finds the lines of a call in both. */
function asJson({ level, message, error, call }: LogRecord, time: Date): string {
  return JSON.stringify({
    timestamp: time.toISOString(),
    level,
    message,
    logger: 'voqalize',
    service: 'brain',
    session_id: call === null ? outside : call.sessionId || undefined,
    agent_id: call?.agentId || undefined,
    exception: isA(error, Error) ? errorText(error) : undefined,
    fields: error === undefined || isA(error, Error) ? undefined : { detail: errorText(error) },
  })
}

/**
 * Runs `fn` so that every line the SDK logs in it, and in what it starts, carries the call's ids.
 * Your callbacks already run like this; use it for work on a call that begins elsewhere.
 */
export function sessionContext<T>(
  sessionId: string,
  fn: () => T,
  options: { readonly agentId?: string | undefined } = {},
): T {
  const call = currentCall() ?? { agentId: null, turnId: null, turn: null, sent: null, over: null }
  // All the rest stays: the code inside is still in its call and its turn.
  return runInCall({ ...call, sessionId, agentId: options.agentId || call.agentId }, fn)
}
