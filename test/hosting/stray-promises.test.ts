/**
 * A customer who writes plain JavaScript may give a promise where a value belongs, such as an `async`
 * brain factory. When it fails, only the call it is for may end. Vitest fails the run for a rejection
 * that nobody handles, which in production ends the process and every call in it.
 */
import { afterEach, beforeEach, expect, onTestFinished, test } from 'vitest'
import { WebSocket } from 'ws'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type Session, type Speaking, type UserMessage } from '../../src/index.ts'
import { attachWith } from '../../src/hosting/attach.ts'
import type { AttachOptions, BrainFactory, RunSessionOptions, ServeOptions } from '../../src/hosting/options.ts'
import { runSession } from '../../src/hosting/run-session.ts'
import { serveWith } from '../../src/hosting/serve.ts'
import { verifyToken } from '../../src/hosting/token.ts'
import { SessionStartFrame, UserMessageFrame } from '../../src/wire/frames.ts'
import { WireSerializer } from '../../src/wire/serializer.ts'
import { Wire, type WireConfig } from '../../src/wire/transport.ts'
import { openCall, startAgent, startCortex, untilTime } from '../support/agent.ts'
import { Endpoint, httpServer, quiet, socketServer, until, VoiceSide } from '../support/net.ts'
import { captureLogs } from '../support/session.ts'

class Echo extends Brain {
  override async *onUserMessage(_session: Session, msg: UserMessage): Speaking {
    yield new SpeechStart()
    yield new SpeechChunk(`echo:${msg.text}`)
    yield new SpeechEnd()
  }
}

let logs: ReturnType<typeof captureLogs>
beforeEach(() => void (logs = captureLogs()))
afterEach(() => logs.stop())

const down = (): Error => new Error('db is down')
/** What may stand where a value belongs, and what is logged of its failure. */
const STRAYS: [string, () => unknown, boolean][] = [
  ['a promise that is rejected', () => Promise.reject(down()), true],
  ['a promise that is rejected later', () => new Promise((_resolve, reject) => setImmediate(() => reject(down()))), true],
  ['a promise with a `then` of its own', () => Object.assign(Promise.reject(down()), { then: () => { throw new Error('mine') } }), true],
  ['a promise whose `then` cannot be read', () => Object.defineProperty(Promise.reject(down()), 'then', { get() { throw new Error('mine') } }), true],
  ['an object whose `then` throws', () => ({ then() { throw down() } }), true],
  ['an object that rejects twice', () => ({ then(_ok: unknown, no: (e: Error) => void) { no(down()); no(down()) } }), true],
  ['an object whose `then` cannot be read', () => ({ get then() { throw down() } }), false],
  ['a promise that never ends', () => new Promise(() => {}), false],
]
const noted = () => logs.lines.filter((line) => line.level === 'ERROR' && /gave a promise, which failed/.test(line.message))

async function expectNoted(expected: boolean): Promise<void> {
  if (expected) await until(() => noted().length > 0)
  await quiet(5)
  expect(noted().map((line) => (line.error as Error).message)).toEqual(expected ? ['db is down'] : [])
}

/** Brains from a factory whose second one is no brain. */
function secondIs(stray: () => unknown): BrainFactory {
  let made = 0
  return () => (++made === 2 ? stray() : new Echo()) as Brain
}

test.each(STRAYS)('attach, with a brain factory that gives %s: the other call goes on', async (_name, stray, isNoted) => {
  const { server, port } = await httpServer()
  attachWith(server, { path: '/b', brain: secondIs(stray), allowUnverified: true }, { clock: new FakeClock() })
  const wires = ['good', 'bad'].map((id) => new WebSocket(`ws://127.0.0.1:${port}/b?session_id=${id}`))
  const heard: string[] = []
  const [good, bad] = wires as [WebSocket, WebSocket]
  const serializer = new WireSerializer()
  for (const ws of wires) onTestFinished(() => ws.terminate())
  let code = 0
  // One of the two gets the stray one, whichever is served second.
  const over = new Promise<WebSocket>((resolve) => {
    for (const ws of wires) ws.on('close', (given) => ((code = given), resolve(ws === good ? bad : good)))
  })
  const other = await over
  expect(code).toBe(1000)
  other.on('message', (data: Buffer) => {
    const frame = serializer.deserializeMessage(data)
    if (frame instanceof Object && frame.frame === 'SpeechChunkFrame') heard.push(frame.text)
  })
  other.send(serializer.serialize(new SessionStartFrame({ sessionId: 's', turnId: 1n })))
  other.send(serializer.serialize(new UserMessageFrame({ turnId: 2n, text: 'still' })))
  await until(() => heard.length > 0)
  expect(heard).toEqual(['echo:still'])
  await expectNoted(isNoted)
})

test.each(STRAYS)('runSession, with a brain factory that gives %s: the other call goes on', async (_name, stray, isNoted) => {
  const brain = secondIs(stray)
  const [mine, theirs] = Endpoint.pair()
  const good = runSession(mine, { brain, sessionId: 'good', allowUnverified: true })
  const [socket] = Endpoint.pair()
  const bad = runSession(socket, { brain, sessionId: 'bad', allowUnverified: true })
  await expect(bad).rejects.toThrow(/must (return a new Brain at once, not a promise|be a function that returns a new Brain)/)
  const voice = new VoiceSide(theirs)
  await voice.send(new SessionStartFrame({ sessionId: 'good', turnId: 1n }))
  await voice.send(new UserMessageFrame({ turnId: 2n, text: 'still' }))
  expect(await voice.textContaining('')).toBe('echo:still')
  await expectNoted(isNoted)
  theirs.close()
  await good
})

test.each(STRAYS)('serve, with a brain factory that gives %s: it ends with an error, as for one that throws', async (_name, stray, isNoted) => {
  const cortex = await startCortex()
  let ended = 0
  let made = 0
  class Counted extends Echo {
    override onSessionEnd(): void {
      ended++
    }
  }
  const { run } = startAgent(cortex, { brain: () => (++made === 2 ? stray() : new Counted()) as Brain })
  const { voice } = await openCall(cortex, 'good')
  await voice.send(new UserMessageFrame({ turnId: 2n, text: 'hi' }))
  await voice.textContaining('')
  await openCall(cortex, 'bad')
  await expect(run).rejects.toThrow(/new Brain/)
  expect(ended).toBe(1)
  await expectNoted(isNoted)
})

// After a drop, Python's `serve` logs what its provider threw and returns.
test.each(STRAYS)('serve, with an authorizationProvider that gives %s: it ends, at once and after a drop', async (_name, stray, isNoted) => {
  const refused = /authorizationProvider must return the header at once, as text/
  for (const badAt of [1, 2]) {
    logs.lines.length = 0
    const { url } = await socketServer((ws) => void ws.close(1011))
    let asked = 0
    const authorizationProvider = () => (++asked === badAt ? stray() : 'Bearer t') as string
    const clock = new FakeClock()
    let ended: unknown
    const over = serveWith(() => new Echo(), { version: '1', cortexUrl: url, authorizationProvider }, { clock, random: () => 0.5 })
    over.then(() => (ended = 'returned'), (error: unknown) => (ended = error))
    await untilTime(clock, () => ended !== undefined)
    if (badAt === 1) expect((ended as Error).message).toMatch(refused)
    else {
      expect(ended).toBe('returned')
      const last = logs.lines.find((line) => line.message === 'cortex: wire.recv failed; stopping')
      expect((last?.error as Error).message).toMatch(refused)
    }
    await expectNoted(isNoted)
  }
})

test('the error says that the function may not be async', async () => {
  const [socket] = Endpoint.pair()
  const brain = (async () => new Echo()) as unknown as BrainFactory
  await expect(runSession(socket, { brain, sessionId: 's', allowUnverified: true })).rejects.toThrow('it may not be async')
  const authorizationProvider = (async () => 'Bearer t') as unknown as () => string
  const options: ServeOptions = { version: '1', cortexUrl: 'ws://127.0.0.1:1', authorizationProvider }
  await expect(serveWith(() => new Echo(), options, { clock: new FakeClock(), random: () => 0.5 })).rejects.toThrow('it may not be async')
  expect(noted()).toEqual([])
})

test('an option that is a promise is refused by its name, and its failure is logged', async () => {
  const run = { brain: () => new Echo(), sessionId: 's', token: 't', expectAgent: 'a', publicKeys: 'k', queueSize: 1, allowUnverified: false }
  const call = { ...run, path: '/b' }
  const agent = { version: '1', cortexUrl: 'ws://127.0.0.1:1', apiKey: 'k', queueSize: 1 }
  const fresh = (base: object, name: string, list: boolean) => {
    const bad = Promise.reject(down())
    return { ...base, [name]: list ? ['x', bad] : bad }
  }
  const { server } = await httpServer()
  const names = [...Object.keys(run).map((name) => [name, false] as const), ['expectAgent', true], ['publicKeys', true]] as const
  for (const [name, list] of names) {
    const [socket] = Endpoint.pair()
    const over = runSession(socket, fresh(run, name, list) as unknown as RunSessionOptions)
    await expect(over).rejects.toThrow(`runSession: ${name} must be the value itself`)
    const attach = () => attachWith(server, fresh(call, name, list) as unknown as AttachOptions, { clock: new FakeClock() })
    expect(attach).toThrow(`attach: ${name} must be the value itself`)
  }
  expect(server.listenerCount('upgrade')).toBe(0)
  for (const name of Object.keys(agent)) {
    const over = serveWith(() => new Echo(), fresh(agent, name, false) as unknown as ServeOptions, { clock: new FakeClock(), random: () => 0.5 })
    await expect(over).rejects.toThrow(`serve: ${name} must be the value itself`)
  }
  await quiet(5)
  expect(noted()).toHaveLength(2 * names.length + Object.keys(agent).length)
})

test('a promise in place of the socket, of the brain option of serve, or of one header', async () => {
  const bad = (): never => Promise.reject(down()) as never
  await expect(runSession(bad(), { brain: () => new Echo(), sessionId: 's', allowUnverified: true })).rejects.toThrow('not a promise of one')
  await expect(serveWith(bad(), { version: '1', cortexUrl: 'ws://127.0.0.1:1', apiKey: 'k' }, { clock: new FakeClock(), random: () => 0.5 }))
    .rejects.toThrow('serve: brain must be the value itself')
  const wire = new Wire({ url: 'ws://127.0.0.1:1', headers: { Authorization: bad() } })
  await expect(wire.start()).rejects.toThrow('wire: headers: Authorization must be the value itself')
  await quiet(3)
  expect(noted()).toHaveLength(3)
})

test('two promises in one call are both taken care of', async () => {
  const [socket] = Endpoint.pair()
  const bad = { brain: () => new Echo(), sessionId: 's', token: Promise.reject(down()), publicKeys: [Promise.reject(down())], expectAgent: 'a' }
  await expect(runSession(socket, bad as unknown as RunSessionOptions)).rejects.toThrow(TypeError)
  await quiet(3)
  expect(noted()).toHaveLength(2)
})

test('verifyToken and Wire, which customers may call themselves', async () => {
  const token = Promise.reject(down()) as unknown as string
  expect(verifyToken(token, 's', { publicKeys: [], allowUnverified: false })).toBeNull()
  const headersProvider = (() => Promise.reject(down())) as unknown as () => Record<string, string>
  await expect(new Wire({ url: 'ws://127.0.0.1:1', headersProvider }).start()).rejects.toThrow('it may not be async')
  expect(() => new Wire({ url: Promise.reject(down()) } as unknown as WireConfig)).toThrow('wire: url must be the value itself')
  await quiet(3)
  expect(noted()).toHaveLength(3)
})
