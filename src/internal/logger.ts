/**
 * The SDK's logger. Every line carries the call's ids from `internal/context.ts`. What a caller
 * said, tool arguments and the values of an app event go to `debug` only.
 *
 * This body is a start, so that every builder can log and test it: `setLogSink` replaces where the
 * lines go. The Session builder adds levels, formats and `configureLogging` (`src/log.ts`).
 */
import { currentCall, type CallContext } from './context.ts'

export type LogLevel = 'DEBUG' | 'INFO' | 'WARNING' | 'ERROR'

export interface LogRecord {
  readonly level: LogLevel
  readonly message: string
  /** What was thrown, for a line about a failure. Undefined when there was none. */
  readonly error: unknown
  /** The call the line belongs to, or null. */
  readonly call: CallContext | null
}

export type LogSink = (record: LogRecord) => void

const toStandardError: LogSink = ({ level, message, error, call }) => {
  if (level === 'DEBUG') return
  console.error(`${level.padEnd(8)} ${call?.sessionId ?? '-'} ${message}`, ...(error === undefined ? [] : [error]))
}

let sink = toStandardError

/** Sends every line to `next`; null goes back to standard error. */
export function setLogSink(next: LogSink | null): void {
  sink = next ?? toStandardError
}

function write(level: LogLevel) {
  return (message: string, error?: unknown): void => sink({ level, message, error, call: currentCall() })
}

export const log = {
  debug: write('DEBUG'),
  info: write('INFO'),
  warning: write('WARNING'),
  error: write('ERROR'),
}
