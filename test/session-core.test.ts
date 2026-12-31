/** What one call keeps: its requests, its pieces of speech, its steps. Without a socket. */
import process from 'node:process'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Finalize, RequestRejected, TimeoutError, Unsupported, WireError, type TurnStep } from '../src/index.ts'
import { runInCall } from '../src/internal/context.ts'
import type { LogRecord } from '../src/internal/logger.ts'
import { SETTLED_KEPT, TURNS_REMEMBERED } from '../src/internal/session-core.ts'
import { abortError } from '../src/internal/turn.ts'
import { ResponseFrame } from '../src/wire/frames.ts'
import { Capability, ErrorCode, RTVIType } from '../src/wire/vocabulary.ts'
import { captureLogs, inTurn, openSession, settled } from './support/session.ts'

let lines: LogRecord[]
let stop: () => void
const unhandled = vi.fn()

beforeEach(() => {
  ;({ lines, stop } = captureLogs())
  unhandled.mockClear()
  process.on('unhandledRejection', unhandled)
})
afterEach(async () => {
  await settled()
  process.off('unhandledRejection', unhandled)
  stop()
  expect(unhandled).not.toHaveBeenCalled()
})

const fin = (speechId: number, heard = 'a') => new Finalize({ speechId, heard, generated: 'a b' })
const failure = (work: Promise<unknown>): Promise<Error> => work.then(() => expect.fail('it did not fail'), (error: Error) => error)

// ─── configure ────────────────────────────────────────────────────────────────

test('configure sends one numbered request, and ends with its answer', async () => {
  const { session, sent, clock } = openSession()
  const first = session.configure({ idle: { timeoutMs: 1 } })
  const second = session.configure({ ack: { enabled: false } })
  expect(sent).toMatchObject([{ frame: 'ConfigureFrame', requestId: 1n }, { frame: 'ConfigureFrame', requestId: 2n }])
  session.settleResponse(new ResponseFrame({ requestId: 2n, accepted: false, detail: 'no', code: ErrorCode.INVALID_REQUEST }))
  session.settleResponse(new ResponseFrame({ requestId: 1n }))
  await first
  expect(await failure(second)).toMatchObject({
    name: 'RequestRejected', message: 'configure rejected: no', op: 'configure', detail: 'no', code: 'invalid_request',
  })
  expect(clock.nextDue()).toBeNull()
  expect(await failure(second)).toBeInstanceOf(RequestRejected)
})

test('a configure without an answer gives up after 10 s, and may be asked again', async () => {
  const { session, sent, advance } = openSession()
  let error: Error | null = null
  session.configure({}).catch((e: Error) => (error = e))
  await advance(9_999)
  expect(error).toBeNull()
  await advance(1)
  expect(error).toBeInstanceOf(TimeoutError)
  expect(error!.message).toBe('configure: Voqalize did not answer within 10s, so whether it applied is unknown')
  session.settleResponse(new ResponseFrame({ requestId: 1n }))
  expect(lines.at(-1)).toMatchObject({ level: 'WARNING', message: 'session s: answer to request 1 arrived with nobody waiting' })
  void session.configure({})
  expect(sent).toHaveLength(2)
  session.discardPending()
})

test('what is refused here is never sent, and is a rejection, not a throw', async () => {
  const { session, sent } = openSession([])
  const named = (error: Error) => [error.name, (error as Unsupported).capability]
  expect(named(await failure(session.configure({ tts: { voice: 'v' } })))).toEqual(['Unsupported', 'string_config'])
  expect(named(await failure(session.configure({ redial: { enabled: true } })))).toEqual(['Unsupported', 'redial'])
  expect(named(await failure(session.configure({ late: {} })))).toEqual(['Unsupported', 'late'])
  // The values come first, then what this Voqalize can do.
  expect(await failure(session.configure({ tts: { language: 'hi' } }))).toMatchObject({ name: 'ConfigError' })
  expect(await failure(session.configure({ tts: { voice: ' ' }, late: {} }))).toMatchObject({ name: 'ConfigError' })
  expect(await failure(session.configure(null as never))).toBeInstanceOf(TypeError)
  expect(sent).toEqual([])
  void session.configure({ redial: { enabled: false }, late: null, stt: { languages: [], model: 'audira' } })
  expect(sent).toHaveLength(1)
  session.discardPending()
})

test('a patience that is no whole number fails at once, where Python waits 10 s for an answer that cannot come', async () => {
  const { session, sent, clock } = openSession()
  expect(await failure(session.configure({ stt: { patience: 5.5 } }))).toMatchObject({ name: 'ConfigError', message: expect.stringContaining('whole number') })
  expect([sent, clock.nextDue()]).toEqual([[], null])
})

test('a change to the settings after the call does not reach the wire, and times are whole', () => {
  const { session, sent } = openSession()
  const config = { stt: { languages: ['hi'] }, tts: { language: 'hi' }, idle: { timeoutMs: 1000.4 }, late: { afterMs: 5000.6 } }
  void session.configure(config)
  config.stt.languages.push('en')
  config.tts.language = 'en'
  expect(sent).toMatchObject([{
    config: { stt: { languages: ['hi'] }, tts: { language: 'hi' }, idle: { timeoutMs: 1000 }, late: { afterMs: 5001 } },
  }])
  session.discardPending()
})

test('the end of the session ends every wait', async () => {
  const { session, clock } = openSession()
  session.nextSpeechId()
  const waits = [session.configure({}), session.cancelSpeech(1)]
  session.discardPending()
  for (const wait of waits) expect(await failure(wait)).toMatchObject({ name: 'AbortError' })
  expect(clock.nextDue()).toBeNull()
  expect(lines.map((line) => line.level)).toEqual(['DEBUG', 'DEBUG'])
})

// Seen on 0.18.0: a request made in on_session_end is sent, and waits for its answer as any other.
test('a request that begins as the session closes is sent, and waits for its own time', async () => {
  const { session, sent, advance } = openSession()
  session.nextSpeechId()
  session.discardPending()
  const waits = [session.configure({}), session.cancelSpeech(1)]
  let over = 0
  for (const wait of waits) wait.catch(() => over++)
  expect(sent.map((f) => f.frame)).toEqual(['ConfigureFrame', 'SpeechCancelFrame'])
  await advance(9_999)
  expect(over).toBe(0)
  await advance(1)
  for (const wait of waits) expect(await failure(wait)).toMatchObject({ name: 'TimeoutError' })
  const answered = session.configure({})
  session.settleResponse(new ResponseFrame({ requestId: 2n }))
  await answered
})

test('a failure that nobody waits for is logged, and does not end the process', async () => {
  const { session } = openSession()
  void session.configure({ stt: { patience: 11 } })
  void session.cancelSpeech(7)
  await settled()
  expect(lines).toMatchObject([
    { level: 'WARNING', message: expect.stringMatching(/^session s: configure failed: ConfigError: stt\.patience is 11/) },
    { level: 'WARNING', message: expect.stringMatching(/^session s: cancel_speech failed: RangeError: /) },
  ])
})

test('a signal ends the waiting only', async () => {
  const { session, sent, clock } = openSession()
  session.nextSpeechId()
  const { signal, abort } = ((c) => ({ signal: c.signal, abort: () => c.abort(new Error('cut')) }))(new AbortController())
  const waits = [session.configure({}, { signal }), session.cancelSpeech(1, { signal })]
  const other = session.cancelSpeech(1)
  expect(sent).toHaveLength(2)
  abort()
  for (const wait of waits) expect(await failure(wait)).toMatchObject({ name: 'AbortError' })
  expect(session.isClosed(1)).toBe(true)
  session.settleUnit(fin(1))
  expect((await other).heard).toBe('a')
  expect(clock.nextDue()).toBeNull()
  // Aborted before it began: nothing is asked for.
  session.nextSpeechId()
  expect(await failure(session.configure({}, { signal }))).toMatchObject({ name: 'AbortError' })
  expect(await failure(session.cancelSpeech(2, { signal }))).toMatchObject({ name: 'AbortError' })
  expect(sent).toHaveLength(2)
  expect(session.isClosed(2)).toBe(false)
})

// ─── cancelSpeech ─────────────────────────────────────────────────────────────

test('two cancels of one speech are one request and one answer', async () => {
  const { session, sent } = openSession()
  expect([session.nextSpeechId(), session.nextSpeechId()]).toEqual([1, 2])
  expect(session.isClosed(1)).toBe(false)
  const both = [session.cancelSpeech(1), session.cancelSpeech(1)]
  expect(sent).toMatchObject([{ frame: 'SpeechCancelFrame', speechId: 1n }])
  expect([session.isClosed(1), session.isClosed(2)]).toEqual([true, false])
  const answer = fin(1)
  session.settleUnit(answer)
  expect(await Promise.all(both)).toEqual([answer, answer])
  expect(await session.cancelSpeech(1)).toBe(answer)
  expect(sent).toHaveLength(1)
  expect(session.isClosed(1)).toBe(true)
})

test('a cancel without an answer opens the speech again, sends an end held back, and may be asked again', async () => {
  const { session, sent, advance } = openSession()
  session.nextSpeechId()
  const first = failure(session.cancelSpeech(1))
  await advance(4_000)
  const second = failure(session.cancelSpeech(1))
  session.withholdEnd(1)
  await advance(6_000)
  expect((await first).message).toBe('cancel_speech: Voqalize did not finalize speech 1 within 10s')
  expect(sent.map((f) => f.frame)).toEqual(['SpeechCancelFrame', 'SpeechEndFrame'])
  expect(session.isClosed(1)).toBe(false)
  // The other one waits for its own 10 s, and the end is not sent twice.
  await advance(3_999)
  const third = session.cancelSpeech(1)
  expect(sent).toHaveLength(3)
  session.settleUnit(fin(1))
  expect((await third).speechId).toBe(1)
  await expect(second).rejects.toThrow('it did not fail')
  expect(sent).toHaveLength(3)
})

test('an end is held back only while a cancel waits', async () => {
  const { session, sent, advance } = openSession()
  session.nextSpeechId()
  session.withholdEnd(1)
  const cancel = failure(session.cancelSpeech(1))
  await advance(10_000)
  expect((await cancel).name).toBe('TimeoutError')
  expect(sent.map((f) => f.frame)).toEqual(['SpeechCancelFrame'])
})

test('a cancel that cannot be asked for says why', async () => {
  const { session, sent } = openSession()
  for (let i = 0; i < SETTLED_KEPT + 1; i++) session.settleUnit(fin(session.nextSpeechId()))
  expect((await session.cancelSpeech(2)).speechId).toBe(2)
  const reason = async (id: number | null) => {
    const error = await failure(session.cancelSpeech(id))
    expect(error).toBeInstanceOf(RangeError)
    return error.message
  }
  expect(await reason(1)).toBe('cancel_speech: speech 1 finalized more than 64 units ago, and its Finalize went to on_finalize')
  expect(await reason(99)).toBe('cancel_speech: speech 99 was never opened by this session')
  expect(await reason(0)).toBe('cancel_speech: speech 0 was never opened by this session')
  expect(await reason(null)).toBe(
    'cancel_speech: this SpeechStart has no speech_id yet. The SDK writes it when it consumes the yield, ' +
      'so cancel after `yield start`.',
  )
  expect(await failure(openSession([]).session.cancelSpeech(null))).toMatchObject({ op: 'cancel_speech', capability: 'speech_cancel' })
  expect(sent).toEqual([])
})

// ─── To the app ───────────────────────────────────────────────────────────────

test('a message to the app names its turn, and only a brain\'s kinds go out', () => {
  const { session, sent } = openSession([])
  runInCall(inTurn(3), () => session.sendRtvi(RTVIType.SERVER_MESSAGE))
  runInCall(inTurn(null), () => session.sendRtvi(RTVIType.SERVER_RESPONSE, { a: 1 }, { id: '' }))
  session.dispatch({ type: 'action', command: 'show', payload: { b: null } })
  expect(sent).toEqual([
    { frame: 'RTVIFrame', type: 'server-message', data: null, id: null, turnId: 3n },
    { frame: 'RTVIFrame', type: 'server-response', data: { a: 1 }, id: '', turnId: null },
    { frame: 'RTVIFrame', type: 'ui-command', data: { command: 'show', payload: { b: null } }, id: null, turnId: null },
  ])
  expect(() => session.sendRtvi(RTVIType.CLIENT_MESSAGE)).toThrow(new WireError(
    "a brain may not send RTVI 'client-message': the app originates it. Sendable types are " +
      "['error-response', 'server-message', 'server-response', 'ui-command', 'ui-job-group'].",
  ))
  expect(() => session.dispatch((() => {}) as never)).toThrow(TypeError)
  expect(sent).toHaveLength(3)
})

test('a very long session id is cut in the log, and nowhere else', () => {
  const id = 'x'.repeat(12_000)
  const { session } = openSession(undefined, id)
  session.end()
  expect(session.id).toBe(id)
  expect(lines[0]?.message).toBe(`session ${'x'.repeat(100)}... (12000 characters): ending (reason=agent_ended)`)
})

test('the session ends once, and the reason stays here', () => {
  const { session, sent } = openSession()
  session.end()
  session.end('again')
  expect(sent).toEqual([{ frame: 'EndFrame' }])
  expect(lines).toMatchObject([{ level: 'INFO', message: 'session s: ending (reason=agent_ended)' }])
})

test('work in the background may fail', async () => {
  const { session } = openSession()
  const error = new Error('boom')
  session.background(Promise.reject(error))
  session.background(Promise.reject(abortError('cut')))
  session.background(undefined as never)
  await settled()
  expect(lines).toMatchObject([
    { level: 'ERROR', message: 'session s: background work failed', error }, { level: 'DEBUG' },
  ])
})

// ─── Steps ────────────────────────────────────────────────────────────────────

test('the times of a step are whole, and count from the start of its turn', async () => {
  const { session, sent, advance } = openSession()
  session.beganTurn(2)
  await advance(100.4)
  const step: TurnStep = { kind: 'tool', name: 't', durationMs: 20.6 }
  session.reportStep(step, { turnId: 2 })
  session.reportStep({ ...step, durationMs: 500 }, { turnId: 2 })
  session.reportStep({ ...step, startMs: 1.6, firstOutputMs: 2.4, provider: 'acme' }, { turnId: 9 })
  expect(sent).toMatchObject([
    { turnId: 2n, startMs: 79, durationMs: 21, firstOutputMs: null, provider: '', counts: {} },
    { startMs: 0, durationMs: 500 },
    { turnId: 9n, startMs: 2, firstOutputMs: 2, provider: 'acme' },
  ])
})

test('the start of a turn is remembered for the latest turns only', () => {
  const { session } = openSession()
  for (let turn = 1; turn <= TURNS_REMEMBERED + 1; turn++) session.beganTurn(turn)
  const report = (turnId: number) => session.reportStep({ kind: 'k', name: 'n', durationMs: 1 }, { turnId })
  expect(() => report(1)).toThrow(new RangeError('report_step: turn 1 began too long ago to place the step; give its start_ms.'))
  expect(() => report(2)).not.toThrow()
})

test('any name can be counted, and a count that is not whole loses the step, not the turn', () => {
  const { session, sent } = openSession([Capability.TURN_STEPS])
  const step = { kind: 'k', name: 'n', durationMs: 1, startMs: 0 }
  session.reportStep({ ...step, counts: JSON.parse('{"__proto__": 2, "rows": 3}') as Record<string, number> }, { turnId: 1 })
  expect(sent).toHaveLength(1)
  expect(Object.entries((sent[0] as { counts: object }).counts)).toEqual([['__proto__', 2n], ['rows', 3n]])
  session.reportStep({ ...step, counts: { rows: 1.5 } }, { turnId: 1 })
  expect(sent).toHaveLength(1)
  expect(lines).toMatchObject([{ level: 'ERROR', message: "session s: a step was not sent: counts['rows'] must be a whole number", error: undefined }])
})

test.each<[string, object]>([
  ['turnId', { turnId: true }],
  ['durationMs', { durationMs: true }],
  ['startMs', { startMs: true }],
  ['firstOutputMs', { firstOutputMs: true }],
  ["counts['rows']", { counts: { rows: true } }],
  ["counts['rows']", { counts: { rows: 'four' } }],
  ['durationMs', { durationMs: 'four' }],
])('a step whose %s is no number is not sent, and the log names it and not its value: %j', (field, wrong) => {
  const { session, sent } = openSession([Capability.TURN_STEPS])
  const { turnId = 1, ...step } = { kind: 'k', name: 'n', durationMs: 1, startMs: 0, ...wrong } as TurnStep & { turnId?: number }
  session.reportStep(step, { turnId })
  expect(sent).toEqual([])
  expect(lines.map((line) => [line.message, line.error])).toEqual([[`session s: a step was not sent: ${field} must be a whole number`, undefined]])
})

test.each([{ idle: { timeoutMs: true } }, { late: { afterMs: true } }, { stt: { patience: true } }])('configure refuses true for a number: %j', async (config) => {
  const { session, sent } = openSession()
  const error = await failure(session.configure(config as never))
  expect(error.message).toMatch(/^(idle\.timeoutMs|late\.afterMs|stt\.patience) must be a number$/)
  expect(sent).toEqual([])
})
