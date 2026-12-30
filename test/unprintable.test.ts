/**
 * Anything can be thrown, and some of it cannot even be read. Whatever a brain throws, wherever, its
 * call goes on or ends, the log says so, and the process and the other calls notice nothing.
 */
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import { REPO_ROOT } from '../parity/runners/bench.ts'
import {
  AppEvents, attach, Brain, configureLogging, defineEvent, ErrorCode, RTVIType, runSession, SpeechChunk, SpeechEnd,
  SpeechStart, type Schema, type Session, type SessionSocket, type Turn, type UserMessage,
} from '../src/index.ts'
import { errorText, log, setLogSink } from '../src/internal/logger.ts'
import { EndFrame, ErrorFrame, FinalizeFrame, InterruptionFrame, RTVIFrame, UserIdleFrame, UserMessageFrame } from '../src/wire/frames.ts'
import { MalformedFrameError, WireSerializer } from '../src/wire/index.ts'
import { rest } from './support/adapter.ts'
import { Caller } from './support/caller.ts'
import { hostedCall } from './support/hosted-call.ts'

const UNPRINTABLE = '<exception str() failed>'
const boom = (): never => {
  throw new Error('a getter that throws')
}
const property = (value: object, name: PropertyKey): object => Object.defineProperty(value, name, { get: boom })
/** A proxy where every single thing that can be asked throws. */
const hostile = (target: object): object =>
  new Proxy(target, Object.fromEntries(Object.getOwnPropertyNames(Reflect).map((name) => [name, boom])))
const revoked = (): object => {
  const { proxy, revoke } = Proxy.revocable({}, {})
  revoke()
  return proxy
}

/** What is thrown, and what the log can say of it. */
const VALUES: [string, () => unknown, string | RegExp][] = [
  ['an error with a stack that throws', () => property(new Error('x'), 'stack'), /^Error: x$/m],
  ['an error with a message that throws', () => property(Object.assign(new Error('x'), { stack: undefined }), 'message'), UNPRINTABLE],
  ['an error with a symbol for a name', () => Object.assign(new Error('x'), { name: Symbol('s'), stack: undefined }), UNPRINTABLE],
  ['an error with a name that throws', () => property(Object.assign(new Error('x'), { stack: '' }), 'name'), UNPRINTABLE],
  ['an error with a cause that throws', () => property(new Error('outer'), 'cause'), /^Error: outer$/m],
  ['an error with such an error as its cause', () => new Error('outer', { cause: hostile(new Error('x')) }), /^Error: outer$[^]*^Caused by: /m],
  ['an error with a stack that is no text', () => Object.assign(new Error('x'), { stack: { toString: boom } }), /^Error: x$/m],
  ['an error of no class', () => Object.setPrototypeOf(new Error('x'), null) as unknown, /./],
  ['an object that cannot be inspected', () => ({ [Symbol.for('nodejs.util.inspect.custom')]: boom }), UNPRINTABLE],
  ['a proxy that throws', () => hostile({}), /./],
  ['a proxy of an error that throws', () => hostile(new Error('x')), /./],
  ['a proxy of a function that throws', () => hostile(() => {}), /./],
  ['a proxy that is revoked', revoked, /./],
  ['an object without a prototype', () => Object.create(null) as unknown, 'null prototype'],
  ['a symbol', () => Symbol('s'), 'Symbol(s)'],
  ['an empty text', () => '', /./],
  ['null', () => null, 'null'],
  ['nothing', () => undefined, /./],
]

let written: string
const strays: unknown[] = []
const stray = (error: unknown): void => void strays.push(typeof error)
beforeEach(() => {
  written = ''
  strays.length = 0
  process.on('unhandledRejection', stray)
  process.on('uncaughtException', stray)
  vi.spyOn(process.stderr, 'write').mockImplementation(((text: string, done?: () => void) => {
    written += text
    done?.()
    return true
  }) as never)
})
afterEach(async () => {
  await rest()
  process.off('unhandledRejection', stray)
  process.off('uncaughtException', stray)
  vi.restoreAllMocks()
  setLogSink(null)
})

type Mode = 'thrown' | 'rejected'
const fail = (value: unknown, mode: Mode): Promise<never> => {
  if (mode === 'rejected') return Promise.reject(value as Error)
  throw value
}

/** Answers what it hears. Where `at` says, it throws. */
class Fragile extends Brain {
  readonly #at: string
  readonly #value: () => unknown
  readonly #mode: Mode
  constructor(at: string, value: () => unknown, mode: Mode) {
    super()
    this.#at = at
    this.#value = value
    this.#mode = mode
  }
  #here<T>(at: string, otherwise: T): T | Promise<never> {
    return at === this.#at ? fail(this.#value(), this.#mode) : otherwise
  }
  override onSessionStart(): Promise<void> {
    return this.#here('onSessionStart', Promise.resolve())
  }
  override greet(): Promise<null> {
    return this.#here('greet', Promise.resolve(null))
  }
  override onUserMessage(session: Session, message: UserMessage, turn: Turn) {
    return message.text === 'hello' ? this.#echo(message) : (this.#here('onUserMessage', null) ?? this.#speak(session, turn))
  }
  async *#echo(message: UserMessage) {
    yield new SpeechStart()
    yield new SpeechChunk(`heard ${message.text}`)
    yield new SpeechEnd()
  }
  async *#speak(session: Session, turn: Turn) {
    const at = this.#at
    if (at === 'background') session.background(this.#mode === 'rejected' ? Promise.reject(this.#value() as Error) : (async () => fail(this.#value(), 'thrown'))())
    if (at === 'configure') void session.configure({ idle: { timeoutMs: 1 } }, { signal: AbortSignal.abort(this.#value()) })
    if (at === 'a setting') void session.configure(Object.defineProperty({}, 'idle', { get: () => { throw this.#value() } }))
    try {
      yield new SpeechStart()
      if (at === 'a turn that speaks') await fail(this.#value(), this.#mode)
      if (at === 'race') await turn.race(Promise.reject(this.#value() as Error))
      if (at === 'a yield') yield Object.defineProperty({}, 'type', { get: () => { throw this.#value() } }) as never
      if (at === 'the cleanup after an interruption') await turn.race(new Promise(() => {}))
      if (at === 'the cleanup of a turn that failed') yield 'not speech' as never
      yield new SpeechEnd()
    } finally {
      if (at.startsWith('the cleanup')) await fail(this.#value(), this.#mode)
    }
  }
  override onUserIdle(): Promise<void> {
    return this.#here('onUserIdle', Promise.resolve())
  }
  override onRtvi(): Promise<void> {
    return this.#here('onRtvi', Promise.resolve())
  }
  override onError(): Promise<void> {
    return this.#here('onError', Promise.resolve())
  }
  override onFinalize(): Promise<void> {
    return this.#here('onFinalize', Promise.resolve())
  }
  override onSessionEnd(): Promise<void> {
    return this.#here('onSessionEnd', Promise.resolve())
  }
}

/** Where a brain can throw, and the line that says so. */
const PLACES: [string, RegExp][] = [
  ['onSessionStart', /ERROR +bad brain: on_session_start failed/],
  ['greet', /ERROR +bad brain: greet failed/],
  ['onUserMessage', /ERROR +bad brain: turn 2 failed/],
  ['a turn that speaks', /ERROR +bad brain: turn 2 failed/],
  ['race', /ERROR +bad brain: turn 2 failed/],
  ['a yield', /ERROR +bad brain: turn 2 failed/],
  ['the cleanup of a turn that is done', /ERROR +bad brain: turn 2 failed/],
  ['the cleanup of a turn that failed', /ERROR +bad brain: the cleanup of turn 2 failed/],
  ['the cleanup after an interruption', /ERROR +bad brain: turn 2 failed after it was interrupted/],
  ['background', /ERROR +bad session bad: background work failed/],
  ['configure', /^$/], // Told to stop waiting, it stops: no news.
  ['a setting', /WARNING +bad session bad: configure failed: /],
  ['onUserIdle', /ERROR +bad brain: turn 3 failed/],
  ['onRtvi', /ERROR +bad brain: onRtvi failed for 'ui-event'/],
  ['onError', /ERROR +bad session: adapter.handleFrame failed for ErrorFrame/],
  ['onFinalize', /ERROR +bad session: adapter.handleFrame failed for FinalizeFrame/],
  ['onSessionEnd', /ERROR +bad brain: onSessionEnd failed/],
]

describe.each<Mode>(['thrown', 'rejected'])('%s', (mode) => {
  test.each(PLACES)('in %s: the log says so, and the calls go on', async (at, line) => {
    for (const [name, make, says] of VALUES) {
      written = ''
      const bad = hostedCall('bad', new Fragile(at, make, mode))
      const good = hostedCall('good', new Fragile('', make, mode))
      await Promise.all([bad.start(), good.start()])
      const over = at === 'onSessionStart' || at === 'greet'
      if (over) {
        const errors = bad.frames.filter((frame) => frame.frame === 'ErrorFrame')
        expect(errors, name).toEqual([expect.objectContaining({ code: ErrorCode.INTERNAL, fatal: true })])
        expect((errors[0] as ErrorFrame).message, name).toMatch(/^(on_session_start|greet) failed: /)
      } else {
        await bad.send(new UserMessageFrame({ turnId: 2n, text: 'go' }))
        await bad.send(new InterruptionFrame({ throughTurn: 2n }))
        await bad.send(new UserIdleFrame({ turnId: 3n, level: 1, idleMs: 1 }))
        await bad.send(new RTVIFrame({ type: RTVIType.UI_EVENT, id: 'e', data: {} }))
        await bad.send(new ErrorFrame({ code: ErrorCode.INTERNAL, message: 'm', fatal: false }))
        await bad.send(new FinalizeFrame({ speechId: 1n, heardText: '' }))
        await bad.send(new UserMessageFrame({ turnId: 4n, text: 'hello' }))
        expect(bad.said(), name).toBe('heard hello')
      }
      await good.send(new UserMessageFrame({ turnId: 2n, text: 'hello' }))
      expect(good.said(), name).toBe('heard hello')
      await Promise.all([bad.send(new EndFrame()), good.send(new EndFrame())])
      await Promise.all([bad.over, good.over])
      expect(strays, name).toEqual([])
      expect(written, name).toMatch(line)
      if (at !== 'configure' && at !== 'a setting') {
        if (make() !== undefined) expect(written, name).toMatch(says)
      }
      expect(written, name).not.toMatch(/ good /)
    }
  })
})

test('from the function that makes the brain: that call ends, the other goes on', async () => {
  for (const [name, make] of VALUES) {
    const good = hostedCall('good', new Fragile('', make, 'thrown'))
    const bad = hostedCall('bad', new Fragile('', make, 'thrown'), () => { throw make() })
    await expect(bad.over.then(() => 'over', () => 'refused'), name).resolves.toBe('refused')
    await good.start()
    await good.send(new UserMessageFrame({ turnId: 2n, text: 'hello' }))
    expect(good.said(), name).toBe('heard hello')
    await good.send(new EndFrame())
    await good.over
  }
  expect(strays).toEqual([])
})

describe('a line of the log', () => {
  const formats: [string, () => void][] = [
    ['as it is by default', () => setLogSink(null)],
    ['as text', () => configureLogging()],
    ['as JSON', () => configureLogging({ jsonLogs: true })],
  ]
  test.each(formats)('%s: never throws, and says that something was thrown', (_, configure) => {
    configure()
    for (const [name, make, says] of VALUES) {
      written = ''
      expect(() => log.error('it failed', make()), name).not.toThrow()
      expect(written, name).toContain('it failed')
      if (typeof says === 'string') expect(written, name).toContain(says)
    }
  })

  test('is lost when it cannot be written, and nothing else', () => {
    vi.mocked(process.stderr.write).mockImplementation(boom)
    const before = process.stderr.listenerCount('error')
    for (const [, configure] of formats) {
      configure()
      expect(() => log.error('it failed', new Error('x'))).not.toThrow()
    }
    expect(process.stderr.listenerCount('error')).toBe(before)
    setLogSink(boom)
    expect(() => log.error('it failed')).not.toThrow()
  })

  test('the causes that can be read are written', () => {
    const inner = Object.assign(new Error('inner', { cause: 'why' }), { stack: undefined })
    const outer = property(Object.assign(new Error('x'), { cause: inner }), 'stack')
    expect(errorText(outer)).toBe('Error: x\nCaused by: Error: inner\nCaused by: why')
  })
})

test('standard error that is closed loses the lines, and ends nothing', async () => {
  const script = `
    import { configureLogging } from ${JSON.stringify(join(REPO_ROOT, 'src/index.ts'))}
    import { log } from ${JSON.stringify(join(REPO_ROOT, 'src/internal/logger.ts'))}
    process.stdin.once('data', async () => {
      for (const jsonLogs of [undefined, false, true]) {
        if (jsonLogs !== undefined) configureLogging({ jsonLogs })
        for (let i = 0; i < 3; i++) {
          log.error('one'); log.error('two')
          for (let round = 0; round < 5; round++) await new Promise((resolve) => setImmediate(resolve))
        }
      }
      console.log('alive', process.stderr.listenerCount('error'))
      process.exit()
    })
    console.log('ready')`
  const child = spawn(process.execPath, ['--input-type=module-typescript', '-e', script], { stdio: 'pipe' })
  let out = ''
  child.stdout.on('data', (data: Buffer) => {
    out += data.toString()
    if (out === 'ready\n') child.stdin.write('go\n')
  })
  child.stderr.destroy()
  const code = await new Promise((resolve) => child.once('close', resolve))
  expect([code, out]).toEqual([0, 'ready\nalive 0\n'])
})

test('a value that cannot be asked for its class is refused with a reason', async () => {
  const odd = (): object => property({}, 'constructor')
  class Odd extends Brain {
    override async *onUserMessage() {
      yield odd() as never
    }
  }
  const call = hostedCall('bad', new Odd())
  await call.start()
  await call.send(new UserMessageFrame({ turnId: 2n, text: 'go' }))
  expect(written).toContain('WireError: a brain may not yield an object')
  await call.send(new EndFrame())
  await call.over
})

test('from the function that makes the brain, behind attach: the socket is closed, the other goes on', async () => {
  const server = createServer()
  let next = (): Brain => new Fragile('', () => null, 'thrown')
  attach(server, { path: '/brain', allowUnverified: true, brain: () => next() })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  onTestFinished(() => void server.close())
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/brain`
  using good = await Caller.start(url, 'good')
  for (const [name, make] of VALUES) {
    next = () => { throw make() }
    using bad = await Caller.start(url, 'bad')
    await bad.until(() => bad.closed !== null, `${name}: the socket is closed`)
    expect(bad.closed, name).toMatchObject({ code: 1000 })
  }
  expect(await good.answered(good.say('hello'))).toBe('heard hello')
  expect(strays).toEqual([])
})

test('a socket of the customer that fails with such a value ends its call only', async () => {
  for (const [name, make] of VALUES) {
    written = ''
    const socket = Object.assign(new EventEmitter(), {
      readyState: 1, bufferedAmount: 0, send: (_: unknown, done?: () => void) => done?.(), close: () => {}, terminate: () => {}, ping: () => {}, pause: () => {}, resume: () => {},
    })
    const over = runSession(socket as unknown as SessionSocket, { brain: () => new Fragile('', make, 'thrown'), sessionId: 'bad', allowUnverified: true })
    expect(() => socket.emit('error', make()), name).not.toThrow()
    socket.emit('close', 1006, Buffer.from(''))
    await over
    expect(written, name).toMatch(/^INFO .* session: the socket failed: /)
  }
})

test('where the caller gets the error, it is one that can be read', () => {
  for (const [name, make] of VALUES) {
    const thrown = (): never => { throw make() }
    const frame = new RTVIFrame({ type: RTVIType.SERVER_MESSAGE, id: 'e', data: { toJSON: thrown } })
    expect(() => new WireSerializer().serialize(frame), name).toThrow(MalformedFrameError)
    const schema = { '~standard': { version: 1, vendor: 'none', validate: thrown, jsonSchema: { input: thrown, output: thrown } } }
    expect(() => defineEvent('set', schema as unknown as Schema<unknown, unknown>), name).toThrow(/^defineEvent\('set'\): the schema cannot be written as JSON Schema: /)
  }
})

test('a schema that throws such a value: the event is dropped', () => {
  for (const [name, make] of VALUES) {
    const schema = {
      '~standard': {
        version: 1, vendor: 'none', validate: () => { throw make() },
        jsonSchema: { input: () => ({ type: 'object', properties: { a: {} } }), output: () => ({}) },
      },
    } as unknown as Schema<unknown, unknown>
    const events = new AppEvents(defineEvent('set', schema))
    expect(events.parse({ type: RTVIType.UI_EVENT, id: null, data: { event: 'set', payload: { a: 1 } } }), name).toBeNull()
  }
})
