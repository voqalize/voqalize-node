/** The small parts that everything else stands on, where a mistake would show far away. */
import { EventEmitter } from 'node:events'
import process from 'node:process'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { Brain, type Session } from '../../src/index.ts'
import { bindSession, sessionOf } from '../../src/internal/brain-session.ts'
import { runInCall } from '../../src/internal/context.ts'
import { declared, placeOf } from '../../src/internal/declared.ts'
import { errorText, log, setLogSink, writeLine, type LogRecord } from '../../src/internal/logger.ts'
import { isStrayPromise, refusePromises } from '../../src/internal/promises.ts'
import { systemClock } from '../../src/internal/system-clock.ts'
import { CONTEXT } from '../support/adapter.ts'
import { captureLogs } from '../support/session.ts'

afterEach(() => {
  setLogSink(null)
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.resetModules()
})
const session = (id: string): Session => ({ id }) as Session

describe('the session of a brain', () => {
  class Quiet extends Brain {
    override onUserMessage(): void {}
  }

  test('does not show when the brain is copied or written as JSON', () => {
    const brain = new Quiet()
    bindSession(brain, session('PRIVATE'))
    expect([Reflect.ownKeys({ ...brain }), JSON.stringify(brain)]).toEqual([[], '{}'])
  })

  test('is the one of the last call, for a brain that is used again', () => {
    const brain = new Quiet()
    bindSession(brain, session('first'))
    bindSession(brain, session('second'))
    expect(brain.session.id).toBe('second')
  })

  test('is found by another copy of the package', async () => {
    const brain = {}
    bindSession(brain, session('s'))
    vi.resetModules()
    const other = await import('../../src/internal/brain-session.ts')
    expect(other.bindSession).not.toBe(bindSession)
    expect(other.sessionOf(brain)).toBe(sessionOf(brain))
  })
})

test('definitions are counted together by all copies of the package, and nothing else has a place', async () => {
  const first = placeOf(declared({}))!
  vi.resetModules()
  const other = await import('../../src/internal/declared.ts')
  expect(other.declared).not.toBe(declared)
  const second = other.declared(() => {})
  expect(placeOf(second)).toBe(first + 1)
  expect(Object.keys(second)).toEqual([])
  for (const value of [undefined, null, 5, 'text', {}, () => {}]) expect(placeOf(value)).toBeNull()
})

test('the real clock: one that only goes forward, the time of day, and timers that can be stopped', () => {
  vi.useFakeTimers({ now: 5_000 })
  const began = systemClock.now()
  const fired: string[] = []
  systemClock.setTimer(() => void fired.push('kept'), 100)
  systemClock.setTimer(() => void fired.push('stopped'), 50).cancel()
  vi.advanceTimersByTime(99)
  expect(fired).toEqual([])
  vi.advanceTimersByTime(1)
  expect([fired, systemClock.now() - began, systemClock.wall()]).toEqual([['kept'], 100, 5_100])
})

describe('the log', () => {
  /** Standard error, which keeps the lines and takes them when it is told to. */
  function fakeStderr() {
    const lines: string[] = []
    const taken: (() => void)[] = []
    const stderr = Object.assign(new EventEmitter(), {
      write: (text: string, done: () => void) => (lines.push(text), taken.push(done), true),
    })
    vi.spyOn(process, 'stderr', 'get').mockReturnValue(stderr as never)
    return { stderr, lines, take: () => taken.shift()!() }
  }
  const round = () => new Promise((resolve) => setImmediate(resolve))

  test('each line has its level and its call, and DEBUG is left out until it is asked for', async () => {
    const { lines, take } = fakeStderr()
    runInCall(CONTEXT, () => {
      log.debug('what was said')
      log.info('one')
    })
    log.warning('two')
    log.error('three', 'why')
    expect(lines).toEqual(['INFO     s one\n', 'WARNING  - two\n', 'ERROR    - three\nwhy\n'])
    for (let i = 0; i < 3; i++) take()
    await round() // how many are on their way is counted for the whole process
    const records: LogRecord[] = []
    setLogSink((record) => void records.push(record))
    for (const level of ['debug', 'info', 'warning', 'error'] as const) log[level](level)
    expect(records.map((record) => record.level)).toEqual(['DEBUG', 'INFO', 'WARNING', 'ERROR'])
  })

  test('an error of standard error is looked away from only while a line of ours is on its way', async () => {
    const { stderr, take } = fakeStderr()
    writeLine('one')
    writeLine('two')
    expect(stderr.listenerCount('error')).toBe(1)
    take()
    await round()
    expect(stderr.listenerCount('error')).toBe(1)
    take()
    // The event comes just after the callback.
    expect(() => stderr.emit('error', new Error('EPIPE'))).not.toThrow()
    await round()
    expect(stderr.listenerCount('error')).toBe(0)
    writeLine('three')
    expect(stderr.listenerCount('error')).toBe(1)
    take()
    await round()
  })

  test('five errors of a chain of causes are written, also of a chain that is a ring', () => {
    let error = new Error('cause 0')
    for (let i = 1; i < 8; i++) error = new Error(`cause ${i}`, { cause: error })
    expect(errorText(error).match(/cause \d/g)).toEqual(['cause 7', 'cause 6', 'cause 5', 'cause 4', 'cause 3'])
    const ring = new Error('ring')
    ring.cause = ring
    expect(errorText(ring).match(/Error: ring/g)).toHaveLength(5)
    expect(errorText('text')).toBe('text')
  })
})

describe('a promise where a value belongs', () => {
  test.each<[string, unknown, boolean]>([
    ['a promise', Promise.resolve(), true], ['a thenable', { then: () => {} }, true],
    ['an object', {}, false], ['null', null, false], ['nothing', undefined, false], ['text', 'then', false],
    ['an object with a field `then`', { then: 'later' }, false],
    ['one whose `then` cannot be read', Object.defineProperty({}, 'then', { get() { throw new Error('no') } }), false],
  ])('%s', (_name, value, stray) => expect(isStrayPromise(value, 'x')).toBe(stray))

  test('a thenable option is refused like a promise, and the log says which one failed', async () => {
    const logs = captureLogs()
    const failing = { then: (_: unknown, reject: (error: Error) => void) => reject(new Error('later')) }
    expect(() => refusePromises({ ok: 1, keys: ['k', failing] }, 'serve')).toThrow(
      new TypeError('serve: keys must be the value itself, not a promise of it'))
    await new Promise((resolve) => setImmediate(resolve))
    expect(logs.lines).toMatchObject([{ level: 'ERROR', message: 'serve: keys gave a promise, which failed' }])
    logs.stop()
  })
})
