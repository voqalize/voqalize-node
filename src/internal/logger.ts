/**
 * The SDK's logger. Every line carries the call's ids from `internal/context.ts`. What a caller
 * said, tool arguments and the values of an app event go to `debug` only.
 *
 * Until `configureLogging` (`src/log.ts`) is called, everything but DEBUG goes to standard error.
 */
import process from 'node:process'
import { inspect } from 'node:util'
import { currentCall, type CallContext } from './context.ts'
import { idForLog, oneLine } from './log-text.ts'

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

/** How many errors of a chain of causes are written. */
const CAUSES = 5

/**
 * An error as text: its stack, and those of its causes. Never its other properties, where libraries
 * keep whole requests, keys included.
 */
export function errorText(error: unknown): string {
  const texts: string[] = []
  for (let at = error; at !== undefined && texts.length < CAUSES; at = at instanceof Error ? at.cause : undefined) {
    texts.push(at instanceof Error ? at.stack || String(at) : typeof at === 'string' ? at : inspect(at, { depth: 6 }))
  }
  return texts.join('\nCaused by: ')
}

const toStandardError: LogSink = ({ level, message, error, call }) => {
  if (level === 'DEBUG') return
  const more = error === undefined ? '' : `\n${errorText(error)}`
  process.stderr.write(`${level.padEnd(8)} ${call?.sessionId ?? '-'} ${message}${more}\n`)
}

let sink = toStandardError

/** Sends every line to `next`; null goes back to standard error. */
export function setLogSink(next: LogSink | null): void {
  sink = next ?? toStandardError
}

/** The one place that every line passes, whatever format it gets: text from outside is made safe here. */
function write(level: LogLevel) {
  return (message: string, error?: unknown): void => {
    const call = currentCall()
    const shown = call === null ? null : { ...call, sessionId: idForLog(call.sessionId) }
    sink({ level, message: oneLine(message), error, call: shown })
  }
}

export const log = {
  debug: write('DEBUG'),
  info: write('INFO'),
  warning: write('WARNING'),
  error: write('ERROR'),
}
