/**
 * What Python takes and this SDK refuses, with the owner's yes, through whole calls: two of them in one
 * process. The other call must notice nothing, and the log must say why without the value.
 */
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { generatedPath } from '../../parity/runners/bench.ts'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type RTVIMessage, type Session, type Speaking, type UserMessage } from '../../src/index.ts'
import { attachWith } from '../../src/hosting/attach.ts'
import type { AttachOptions } from '../../src/hosting/options.ts'
import type { Clock } from '../../src/internal/clock.ts'
import { errorText } from '../../src/internal/logger.ts'
import { Capability, EndFrame, ErrorCode, ErrorFrame, RTVIFrame, RTVIType, SessionStartFrame, UserMessageFrame, WIRE_VERSION, WireSerializer, type Frame } from '../../src/wire/index.ts'
import { flat } from '../support/flat.ts'
import { httpServer, until } from '../support/net.ts'
import { captureLogs } from '../support/session.ts'

interface Case {
  readonly name: string
  readonly token: string
  readonly session_id: string
  readonly keys: readonly string[]
  readonly now: number
}
const data = JSON.parse(readFileSync(generatedPath('brainjwt.json'), 'utf8')) as { cases: Case[]; refused_by_node: Case[] }
const good = data.cases.find((each) => each.name === 'valid')!

const unhandled = vi.fn()
let logs: ReturnType<typeof captureLogs>
beforeEach(() => {
  logs = captureLogs()
  unhandled.mockClear()
  process.on('unhandledRejection', unhandled)
  process.on('uncaughtException', unhandled)
})
afterEach(() => {
  logs.stop()
  process.off('unhandledRejection', unhandled)
  process.off('uncaughtException', unhandled)
  expect(unhandled).not.toHaveBeenCalled()
})

/** Every line that is no INFO, as it is written: with the text of its error. */
const written = () =>
  logs.lines.filter((line) => line.level !== 'INFO').map(({ level, message, error, call }) => ({
    level, message, why: error === undefined ? null : errorText(error).split('\n')[0], session: call?.sessionId ?? null,
  }))
/** All of the log, for a look at what must not be in it. */
const everything = (): string => logs.lines.map(({ message, error }) => `${message}\n${error === undefined ? '' : errorText(error)}`).join('\n')

/** What a user message makes the brain do before it answers. */
type Act = (session: Session) => void

class Answers extends Brain {
  readonly #act: Act
  readonly heard: unknown[] = []
  constructor(act: Act) {
    super()
    this.#act = act
  }
  override async *onUserMessage(session: Session, msg: UserMessage): Speaking {
    if (msg.text === 'act') this.#act(session)
    yield new SpeechStart()
    yield new SpeechChunk(`heard ${msg.text}`)
    yield new SpeechEnd()
  }
  override async onRtvi(_session: Session, msg: RTVIMessage): Promise<void> {
    this.heard.push(msg.data)
  }
}

async function host(options: Partial<AttachOptions> = {}, act: Act = () => {}, clock: Clock = new FakeClock()) {
  const { server, port } = await httpServer(createServer())
  const brains: Answers[] = []
  const brain = () => (brains.push(new Answers(act)), brains.at(-1)!)
  attachWith(server, { path: '/brain', brain, ...(options as { expectAgent: string }) }, { clock })
  return { server, port, brains, clock, brain }
}

class Call {
  readonly #wire = new WireSerializer()
  readonly ws: WebSocket
  readonly #id: string
  readonly frames: Frame[] = []
  closed: { code: number; reason: string } | null = null
  #turn = 1n
  constructor(port: number, id: string, token?: string, path = '/brain') {
    this.#id = id
    this.ws = new WebSocket(`ws://127.0.0.1:${port}${path}?session_id=${id}`, { headers: token === undefined ? {} : { authorization: `Bearer ${token}` } })
    this.ws.on('error', () => {})
    this.ws.on('message', (bytes: Buffer) => this.frames.push(this.#wire.deserialize(bytes)))
    this.ws.on('close', (code, reason) => (this.closed = { code, reason: reason.toString() }))
    onTestFinished(() => this.ws.terminate())
  }
  async open(): Promise<this> {
    await until(() => this.ws.readyState !== WebSocket.CONNECTING)
    return this
  }
  async begin(): Promise<this> {
    await this.open()
    this.send(new SessionStartFrame({ sessionId: this.#id, turnId: 1n, capabilities: new Set([Capability.TURN_STEPS]) }))
    return this
  }
  send(...frames: Frame[]): void {
    for (const frame of frames) this.ws.send(this.#wire.serialize(frame))
  }
  /** Says something, and returns every frame up to the end of the answer. */
  async say(text: string): Promise<Frame[]> {
    const from = this.frames.length
    this.send(new UserMessageFrame({ turnId: ++this.#turn, text }))
    await until(() => this.frames.slice(from).some((frame) => frame.frame === 'SpeechEndFrame'))
    return this.frames.slice(from)
  }
}
const kinds = (frames: Frame[]): string[] => frames.map((frame) => frame.frame)
const ANSWER = ['SpeechStartFrame', 'SpeechChunkFrame', 'SpeechEndFrame']

const wallAt = (seconds: number): Clock => {
  const clock = new FakeClock()
  return { now: () => clock.now(), wall: () => seconds * 1000, setTimer: (fn, ms) => clock.setTimer(fn, ms) }
}

test.each(data.refused_by_node.map((each) => [each.name, each] as const))(
  'a refused token or key closes its own call with 4000: %s',
  async (name, each) => {
    const clock = wallAt(each.now)
    const { server, port, brain } = await host({ expectAgent: 'agent_01TestAgent', publicKeys: [...good.keys] }, undefined, clock)
    // The key is the setting of one brain, so the bad one has a path of its own on the same server.
    attachWith(server, { path: '/other', brain, expectAgent: 'agent_01TestAgent', publicKeys: [...each.keys] }, { clock })
    const other = await new Call(port, good.session_id, good.token).begin()
    expect(kinds(await other.say('one'))).toEqual(ANSWER)

    const bad = await new Call(port, each.session_id, each.token, '/other').open()
    await until(() => bad.closed !== null)
    expect(bad.closed).toEqual({ code: 4000, reason: 'unauthorized' })
    const why = name.startsWith('key') ? /publicKeys has a key that is marked for RSA-PSS/
      : name.includes('deep') ? /its (header|payload) is nested too deeply: at most 2,000 levels are allowed$/ : /its (header|payload) is in UTF-16 or UTF-32/
    expect(written()).toEqual([
      { level: 'WARNING', message: expect.stringMatching(why), why: null, session: null },
      { level: 'WARNING', message: `attach: refused: unauthorized session ${each.session_id}`, why: null, session: null },
    ])
    expect(kinds(await other.say('two'))).toEqual(ANSWER)
    expect(other.closed).toBeNull()
    for (const part of each.token.split('.')) expect(everything()).not.toContain(part.slice(0, 12))
    expect(everything()).not.toContain('BEGIN')
  },
)

const nested = (levels: number, inside = '"secret"'): string => '['.repeat(levels) + inside + ']'.repeat(levels)
/** An RTVI message or a session start whose JSON is this text, which our own codec would not write. */
function rawFrame(kind: 'init' | 'data', json: string): Buffer {
  const varint = (value: number): Buffer => {
    const bytes = []
    for (; value > 0x7f; value >>>= 7) bytes.push((value & 0x7f) | 0x80)
    return Buffer.from([...bytes, value])
  }
  const field = (tag: number, value: Buffer): Buffer => Buffer.concat([varint(tag), varint(value.length), value])
  const text = field(kind === 'init' ? 0x1a : 0x12, Buffer.from(json))
  // Without its version, the wire's, a session does not start.
  return kind === 'init' ? field(0x0a, Buffer.concat([text, Buffer.from([0x20, WIRE_VERSION])])) : field(0x5a, Buffer.concat([Buffer.from([0x08, RTVI_CLIENT_MESSAGE]), text]))
}
const RTVI_CLIENT_MESSAGE = 6

test('the frames made by hand here are good ones, so that the ones below fail for their depth', async () => {
  const { port, brains } = await host({ allowUnverified: true })
  const call = await new Call(port, 'a').begin()
  call.ws.send(rawFrame('data', nested(2_000)))
  await call.say('hi')
  expect(flat(brains[0]!.heard)).toEqual(flat([JSON.parse(nested(2_000))]))
  const second = await new Call(port, 'b').open()
  second.ws.send(rawFrame('init', `{"a":${nested(1_999)}}`))
  expect(kinds(await second.say('hi'))).toEqual(ANSWER)
})

test.each([['one level more', nested(2_001)], ['with NaN', nested(2_001, 'NaN, "secret"')], ['200,000', nested(200_000)]])(
  'deep JSON that arrives is skipped and its call goes on: %s',
  async (_name, json) => {
    const { port, brains } = await host({ allowUnverified: true })
    const [bad, other] = [await new Call(port, 'bad').begin(), await new Call(port, 'other').begin()]
    await other.say('one')
    bad.ws.send(rawFrame('data', json))
    expect(kinds(await bad.say('still here'))).toEqual(ANSWER)
    expect(kinds(await other.say('two'))).toEqual(ANSWER)
    expect(brains.map((brain) => brain.heard)).toEqual([[], []])
    expect(written()).toEqual([
      { level: 'ERROR', message: 'session: malformed payload; skipping', why: "MalformedFrameError: Decoder for 'rtvi' failed: data is nested too deeply: at most 2,000 levels are allowed", session: 'bad' },
    ])
    expect(everything()).not.toContain('secret')
  },
)

test.each([
  ['too deep', `{"a":${nested(2_000)}}`, "Decoder for 'session_start' failed: init is nested too deeply: at most 2,000 levels are allowed"],
  ['no JSON', '{"a": secret}', "Decoder for 'session_start' failed: init is not valid JSON"],
  ['a list', '["secret"]', "a session's init must be a JSON object, not an array"],
])('an init that cannot be used closes its call at once, and the other call goes on: %s', async (_name, json, why) => {
  const { port, brains } = await host({ allowUnverified: true })
  const other = await new Call(port, 'other').begin()
  await other.say('one')
  const bad = await new Call(port, 'bad').open()
  bad.ws.send(rawFrame('init', json))
  bad.send(new UserMessageFrame({ turnId: 2n, text: 'hello?' }))
  await until(() => bad.closed !== null)
  expect(kinds(await other.say('two'))).toEqual(ANSWER)
  expect(bad.closed).toEqual({ code: 1000, reason: '' })
  expect(bad.frames).toEqual([new ErrorFrame({ code: ErrorCode.PROTOCOL, message: why, fatal: true }), new EndFrame()])
  expect(brains.map((brain) => brain.heard)).toEqual([[], []])
  // The message behind it is dropped, at DEBUG, if it came in time.
  expect(written().filter((line) => line.level !== 'DEBUG')).toEqual([
    { level: 'ERROR', message: `session: the call is refused: ${why}`, why: null, session: 'bad' },
  ])
  expect(everything()).not.toContain('secret')
})

test('an app message that cannot be read, before the start, refuses no call', async () => {
  const { port } = await host({ allowUnverified: true })
  const call = await new Call(port, 'a').open()
  call.ws.send(rawFrame('data', '{"a": no}'))
  await call.begin()
  expect(kinds(await call.say('hi'))).toEqual(ANSWER)
  expect(written().map(({ level, message }) => [level, message])).toEqual([['ERROR', 'session: malformed payload; skipping']])
})

test('a second start with a bad init does nothing to a call that has begun', async () => {
  const { port } = await host({ allowUnverified: true })
  const call = await new Call(port, 'a').begin()
  call.ws.send(rawFrame('init', '[1]'))
  call.ws.send(rawFrame('init', '{"a": no}'))
  expect(kinds(await call.say('still here'))).toEqual(ANSWER)
  expect(call.closed).toBeNull()
  expect(written().map(({ level, message }) => [level, message])).toEqual([
    ['ERROR', 'session: malformed payload; skipping'], ['ERROR', 'session: adapter.handleFrame failed for SessionStartFrame'],
  ])
})

test('deep data that a brain sends is left out, and the frames behind it go', async () => {
  let deep: unknown = 'secret'
  // The object around it is one more.
  for (let i = 0; i < 1_999; i++) deep = [deep]
  const { port } = await host({ allowUnverified: true }, (session) => {
    session.sendRtvi(RTVIType.SERVER_MESSAGE, deep)
    session.sendRtvi(RTVIType.SERVER_MESSAGE, { deep: [deep] })
    session.sendRtvi(RTVIType.SERVER_MESSAGE, 'after')
  })
  const [bad, other] = [await new Call(port, 'bad').begin(), await new Call(port, 'other').begin()]
  await other.say('one')
  const frames = await bad.say('act')
  expect(frames.filter((frame) => frame.frame === 'RTVIFrame')).toEqual([deep, 'after'].map((data) => new RTVIFrame({ type: RTVIType.SERVER_MESSAGE, data, turnId: 2n })))
  expect(kinds(await other.say('two'))).toEqual(ANSWER)
  expect(written()).toEqual([
    { level: 'ERROR', message: 'session: serialize failed for RTVIFrame', why: 'MalformedFrameError: RTVIFrame cannot be sent: data is nested too deeply: at most 2,000 levels are allowed', session: 'bad' },
  ])
  expect(everything()).not.toContain('secret')
})

test('true for a whole number: the step is not sent, and the call goes on', async () => {
  const step = { kind: 'k', name: 'n', durationMs: 1 }
  const { port } = await host({ allowUnverified: true }, (session) => {
    session.reportStep({ ...step, counts: { rows: true as never } })
    session.reportStep({ ...step, name: 'after' })
  })
  const [bad, other] = [await new Call(port, 'bad').begin(), await new Call(port, 'other').begin()]
  await other.say('one')
  const frames = await bad.say('act')
  expect(frames.flatMap((frame) => (frame.frame === 'TurnStepFrame' ? [frame.name] : []))).toEqual(['after'])
  expect(kinds(await other.say('two'))).toEqual(ANSWER)
  expect(written()).toEqual([
    { level: 'ERROR', message: "session bad: a step was not sent: counts['rows'] must be a whole number", why: null, session: 'bad' },
  ])
})
