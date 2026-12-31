/**
 * Port of `direct/test_session_logging.py`: the SDK's lines join the rest of the call.
 *
 * What cannot exist in Node: the customer's own logger lines are not tagged, because Node has no
 * logger that everybody shares, as loguru is in Python (`voqalize.sdk.configure_logging` in
 * `parity/surface.yaml`). So the tests look at the SDK's lines. `session_context` never had `tenant_id` or
 * `organization_id` here; the compiler refuses both. That the agent's id is the one of the verified
 * token is for the tests of the token: here the session is given its identity.
 */
import process from 'node:process'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import { hostSession } from '../../src/hosting/run-session.ts'
import { Brain, configureLogging, sessionContext, type Session } from '../../src/index.ts'
import { currentCall, runInCall } from '../../src/internal/context.ts'
import { log, setLogSink } from '../../src/internal/logger.ts'
import { SessionStartFrame } from '../../src/wire/frames.ts'
import { WireSerializer } from '../../src/wire/index.ts'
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
  expect(lines[0]!.call).toEqual({ sessionId: 'sid-1', agentId: 'a1', turnId: null, turn: null, sent: null, over: null })
  expect(lines[1]!.call).toBeNull()
})

test('every line of a session has its id and its agent, also from code that the brain started', async () => {
  class LoggingBrain extends Brain {
    override async onSessionStart(_session: Session) {
      await new Promise((resolve) => setImmediate(resolve))
      log.info('brain: session started')
    }
    override async greet(session: Session) {
      session.end('done')
      return 'hi there'
    }
    override async onUserMessage() {}
  }
  const wire = new WireSerializer()
  const { promise: heard, resolve: hear } = Promise.withResolvers<void>()
  const inbound = [wire.serialize(new SessionStartFrame({ turnId: 1n, sessionId: 'sid-4' }))]
  const channel = {
    send(data: Uint8Array) {
      const frame = wire.deserialize(data)
      if (frame.frame === 'SpeechChunkFrame' && frame.text.includes('hi there')) hear()
    },
    async recv(): Promise<Uint8Array> {
      const next = inbound.shift()
      if (next !== undefined) return next
      await heard
      throw new Error('channel closed')
    },
  }
  const { lines, stop } = captureLogs()
  await hostSession(channel, {
    brain: () => new LoggingBrain(), sessionId: 'sid-4', identity: { agentId: 'agent-9' }, clock: new FakeClock(),
  })
  stop()
  expect(lines.map((line) => line.message)).toContain('brain: session started')
  for (const { call } of lines) expect(call).toMatchObject({ sessionId: 'sid-4', agentId: 'agent-9' })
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

test('a JSON line outside any session has no id, except after a call for text, as in Python', async () => {
  // As at the start of a process: `log.ts` keeps what an earlier call left.
  vi.resetModules()
  const fresh = await import('../../src/log.ts')
  const { log: line } = await import('../../src/internal/logger.ts')
  const lines = (): Record<string, unknown>[] => {
    written = ''
    line.info('outside')
    fresh.sessionContext('sid-5', () => line.info('inside'))
    fresh.sessionContext('', () => line.info('no id'))
    return written.trimEnd().split('\n').map((each) => JSON.parse(each) as Record<string, unknown>)
  }
  fresh.configureLogging({ jsonLogs: true })
  expect(lines().map((each) => ['session_id' in each, each['session_id']])).toEqual([[false, undefined], [true, 'sid-5'], [false, undefined]])
  fresh.configureLogging()
  fresh.configureLogging({ jsonLogs: true })
  expect(lines().map((each) => ['session_id' in each, each['session_id']])).toEqual([[true, '-'], [true, 'sid-5'], [false, undefined]])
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
    expect(sessionContext('other', currentCall)).toEqual({ ...currentCall(), sessionId: 'other' })
    expect(sessionContext('other', currentCall, { agentId: 'b' })).toEqual({ ...currentCall(), sessionId: 'other', agentId: 'b' })
  })
})
