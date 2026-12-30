/**
 * The SDK's logger. Every line carries the call's ids from `internal/context.ts`. What a caller
 * said, tool arguments and the values of an app event go to `debug` only.
 *
 * Until `configureLogging` (`src/log.ts`) is called, everything but DEBUG goes to standard error.
 */
import process from 'node:process'
import { inspect } from 'node:util'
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

function write(level: LogLevel) {
  return (message: string, error?: unknown): void => sink({ level, message, error, call: currentCall() })
}

export const log = {
  debug: write('DEBUG'),
  info: write('INFO'),
  warning: write('WARNING'),
  error: write('ERROR'),
}
