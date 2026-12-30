/**
 * The SDK's logger. Every line carries the call's ids from `internal/context.ts`. What a caller
 * said, tool arguments and the values of an app event go to `debug` only.
 *
 * Until `configureLogging` (`src/log.ts`) is called, everything but DEBUG goes to standard error.
 */
import process from 'node:process'
import { currentCall, type CallContext } from './context.ts'
import { idForLog, oneLine } from './log-text.ts'
import { attempt, isA, stackOf } from './safe-text.ts'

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
 * keep whole requests, keys included. Never throws, whatever was thrown.
 */
export function errorText(error: unknown): string {
  const texts: string[] = []
  const causeOf = (at: unknown): unknown => (isA(at, Error) ? attempt(() => at.cause, undefined) : undefined)
  for (let at = error; at !== undefined && texts.length < CAUSES; at = causeOf(at)) texts.push(stackOf(at))
  return texts.join('\nCaused by: ')
}

const ignore = (): void => {}
/** Lines that standard error has not taken yet. */
let writing = 0

/**
 * Writes a line to standard error. One that is closed, as when what reads our log has gone, says so with
 * an 'error' event, which ends the process when nobody listens. So we listen, but only while we write:
 * what the rest of the process writes is not for us to silence. `console.error` misses the second one.
 */
export function writeLine(line: string): void {
  const { stderr } = process
  if (++writing === 1) stderr.on('error', ignore)
  const written = (): void => {
    if (--writing === 0) stderr.off('error', ignore)
  }
  try {
    // The event comes just after the callback.
    stderr.write(`${line}\n`, () => setImmediate(written))
  } catch (error) {
    written()
    throw error
  }
}

const toStandardError: LogSink = ({ level, message, error, call }) => {
  if (level === 'DEBUG') return
  const more = error === undefined ? '' : `\n${errorText(error)}`
  writeLine(`${level.padEnd(8)} ${call?.sessionId ?? '-'} ${message}${more}`)
}

let sink = toStandardError

/** Sends every line to `next`; null goes back to standard error. */
export function setLogSink(next: LogSink | null): void {
  sink = next ?? toStandardError
}

/**
 * The one place that every line passes, whatever format it gets: text from outside is made safe here.
 * It never throws. Most lines are written where an error has just been caught, and one more there
 * would be unhandled, and end every call of the process.
 */
function write(level: LogLevel) {
  return (message: string, error?: unknown): void => {
    try {
      const call = currentCall()
      const shown = call === null ? null : { ...call, sessionId: idForLog(call.sessionId) }
      sink({ level, message: oneLine(message), error, call: shown })
    } catch {
      // The line is lost. There is nowhere left to say so.
    }
  }
}

export const log = {
  debug: write('DEBUG'),
  info: write('INFO'),
  warning: write('WARNING'),
  error: write('ERROR'),
}
