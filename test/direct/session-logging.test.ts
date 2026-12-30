/**
 * Port of `direct/test_session_logging.py`: the SDK's lines join the rest of the call.
 *
 * What cannot exist in Node: the customer's own logger lines are not tagged, because Node has no
 * logger that everybody shares, as loguru is in Python (`voqalize.sdk.configure_logging` in
 * `parity/surface.yaml`). So the tests look at the SDK's lines. `session_context` never had `tenant_id` or
 * `organization_id` here; the compiler refuses both.
 */
import process from 'node:process'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { configureLogging, sessionContext } from '../../src/index.ts'
import { currentCall, runInCall } from '../../src/internal/context.ts'
import { log, setLogSink } from '../../src/internal/logger.ts'
import { captureLogs, inTurn } from '../support/session.ts'

let written: string
beforeEach(() => {
  written = ''
  vi.spyOn(process.stderr, 'write').mockImplementation((text) => {
    written += String(text)
    return true
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  setLogSink(null)
})

test('the context reaches what was started inside it', async () => {
  const { lines, stop } = captureLogs()
  await sessionContext('sid-1', async () => {
    await new Promise((resolve) => setImmediate(resolve))
    log.info('from a task')
  }, { agentId: 'a1' })
  log.info('outside')
  stop()
  expect(lines[0]!.call).toEqual({ sessionId: 'sid-1', agentId: 'a1', turnId: null, turn: null })
  expect(lines[1]!.call).toBeNull()
})

test('an id that is not known is left out, not blank', () => {
  configureLogging({ jsonLogs: true })
  sessionContext('sid-2', () => log.info('hello'))
  sessionContext('sid-2', () => log.info('hello'), { agentId: '' })
  for (const line of written.trimEnd().split('\n')) {
    expect(JSON.parse(line)).toMatchObject({ session_id: 'sid-2', service: 'brain', level: 'INFO', message: 'hello' })
    expect(line).not.toMatch(/agent_id|organization_id|tenant_id/)
  }
})

test('as JSON, a line has the ids at the top, and an error as text', () => {
  configureLogging({ jsonLogs: true })
  sessionContext('sid-3', () => log.error('failed', new Error('two\nlines', { cause: 'why' })), { agentId: 'a3' })
  expect(written.split('\n')).toHaveLength(2)
  const line = JSON.parse(written) as Record<string, string>
  expect(line).toMatchObject({ session_id: 'sid-3', agent_id: 'a3', level: 'ERROR' })
  expect(line['timestamp']).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
  expect(line['exception']).toMatch(/^Error: two\nlines\n +at [^]*\nCaused by: why$/)
})

test('a line outside any session is written, too', () => {
  configureLogging()
  log.info('no session here')
  expect(written).toMatch(/^\d\d:\d\d:\d\d\.\d{3} INFO     - no session here\n$/)
})

// ─── Beyond Python's tests ────────────────────────────────────────────────────

test('what is less serious than the level is not written', () => {
  const all = () => {
    written = ''
    for (const level of ['debug', 'info', 'warning', 'error'] as const) log[level](level)
    return written.match(/[a-z]+$/gm)
  }
  expect(all()).toEqual(['info', 'warning', 'error'])
  configureLogging()
  expect(all()).toEqual(['info', 'warning', 'error'])
  configureLogging({ level: 'TRACE' })
  expect(all()).toEqual(['debug', 'info', 'warning', 'error'])
  configureLogging({ level: 'SUCCESS', jsonLogs: true })
  expect(all()).toBeNull()
  expect(written.trimEnd().split('\n')).toHaveLength(2)
  configureLogging({ level: 'CRITICAL' })
  expect(all()).toBeNull()
  expect(written).toBe('')
  expect(() => configureLogging({ level: 'debug' as never })).toThrow(new RangeError("Level 'debug' does not exist"))
})

test('what else an error carries is never written', () => {
  const error = Object.assign(new Error('refused'), { headers: { authorization: 'Bearer SECRET' } })
  log.error('failed', error)
  configureLogging()
  log.error('failed', error)
  configureLogging({ jsonLogs: true })
  log.error('failed', error)
  expect(written).toContain('refused')
  expect(written).not.toContain('SECRET')
})

test('detail that JSON cannot hold does not lose the line', () => {
  configureLogging({ jsonLogs: true, level: 'DEBUG' })
  const detail: Record<string, unknown> = { big: 1n }
  detail['me'] = detail
  log.debug('odd', detail)
  expect(JSON.parse(written)).toMatchObject({ message: 'odd', fields: { detail: expect.stringContaining('big: 1n') } })
})

test('a context inside a turn stays in the turn, and in its agent', () => {
  runInCall({ ...inTurn(4), agentId: 'a' }, () => {
    expect(sessionContext('other', currentCall)).toMatchObject({ sessionId: 'other', agentId: 'a', turnId: 4 })
  })
})
