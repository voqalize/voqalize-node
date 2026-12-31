/** `serve`: signing in, stopping, and what one session may not do to the others. */
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type Session, type Speaking, type UserMessage } from '../../src/index.ts'
import type { ServeOptions } from '../../src/hosting/options.ts'
import { serve, serveWith } from '../../src/hosting/serve.ts'
import { SessionRunner, type Emitter } from '../../src/internal/runner.ts'
import { DEFAULT_PRIORITY_MAX } from '../../src/internal/lanes.ts'
import {
  EndFrame, ErrorFrame, FinalizeFrame, InterruptionFrame, SessionStartFrame, SpeechChunkFrame, UserMessageFrame, WIRE_VERSION, type Frame,
} from '../../src/wire/frames.ts'
import { WireSerializer } from '../../src/wire/serializer.ts'
import { Wire } from '../../src/wire/transport.ts'
import { create, toBinary } from '@bufbuild/protobuf'
import { EnvelopeSchema, SessionStartSchema } from '../../src/wire/gen/voqalize/frames/frames_pb.ts'
import { openCall, startAgent, startCortex, TestAdapter, untilTime } from '../support/agent.ts'
import { advance, httpServer, quiet, round, silentServer, socketServer, until, watch } from '../support/net.ts'
import { captureLogs } from '../support/session.ts'

class Echo extends Brain {
  ended = 0
  override async *onUserMessage(_session: Session, msg: UserMessage): Speaking {
    yield new SpeechStart()
    yield new SpeechChunk(`echo:${msg.text}`)
    yield new SpeechEnd()
  }
  override onSessionEnd(_session: Session): void | Promise<void> {
    this.ended++
  }
}

/** A start whose `init` is this text, which our own codec would not write. */
const startBytes = (init: string): Uint8Array => toBinary(EnvelopeSchema, create(EnvelopeSchema, {
  body: { case: 'sessionStart', value: create(SessionStartSchema, { sessionId: 'x', turnId: 1n, init, wireVersion: WIRE_VERSION }) },
}))

const internals = () => ({ clock: new FakeClock(), random: () => 0.5 })
let logs: ReturnType<typeof captureLogs>
beforeEach(() => void (logs = captureLogs()))
afterEach(() => logs.stop())
const logged = (text: string) => logs.lines.some((line) => line.message.includes(text))

test('signs in with the key and says its version', async () => {
  const cortex = await startCortex()
  startAgent(cortex, { brain: () => new Echo() })
  await until(() => cortex.agentRequests.length === 1)
  expect(cortex.agentRequests[0]).toMatchObject({ authorization: 'Bearer welcome', 'x-agent-version': '1.0.0' })
})

test('asks the provider for a new header at every connection', async () => {
  const seen: unknown[] = []
  const { url } = await socketServer((ws, headers) => {
    seen.push(headers.authorization)
    ws.close(1001)
  })
  const stopping = new AbortController()
  let n = 0
  const inner = internals()
  const over = serveWith(
    () => new Echo(),
    { version: '1', cortexUrl: url, authorizationProvider: () => `Bearer t${++n}`, signal: stopping.signal },
    inner,
  )
  await untilTime(inner.clock, () => seen.length >= 3)
  stopping.abort()
  await over
  expect(seen.slice(0, 3)).toEqual(['Bearer t1', 'Bearer t2', 'Bearer t3'])
})

test('asks the provider again at every attempt, also while no attempt succeeds', async () => {
  const { server, port } = await httpServer()
  const seen: unknown[] = []
  // Voqalize is not ready yet: no attempt succeeds, and none is final.
  server.on('upgrade', (request, socket) => {
    seen.push(request.headers.authorization)
    socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
  })
  const stopping = new AbortController()
  let n = 0
  const inner = internals()
  const options = { version: '1', cortexUrl: `ws://127.0.0.1:${port}`, authorizationProvider: () => `Bearer t${++n}`, signal: stopping.signal }
  const over = serveWith(() => new Echo(), options, inner)
  await untilTime(inner.clock, () => seen.length >= 3)
  stopping.abort()
  await over
  expect(seen.slice(0, 3)).toEqual(['Bearer t1', 'Bearer t2', 'Bearer t3'])
})

test('a provider that throws, or gives no text, ends serve with an error', async () => {
  const { url } = await socketServer(() => {})
  const bad: [() => string, RegExp][] = [
    [() => { throw new Error('no token') }, /no token/],
    [(async () => 'Bearer t') as unknown as () => string, /must return the header at once/],
  ]
  for (const [authorizationProvider, message] of bad) {
    const over = serveWith(() => new Echo(), { version: '1', cortexUrl: url, authorizationProvider }, internals())
    await expect(over).rejects.toThrow(message)
  }
})

test('wrong options are a rejection at once', async () => {
  const both = { version: '1', cortexUrl: 'ws://x', apiKey: 'k', authorizationProvider: () => 'x' }
  const bad = [both, { version: '1', cortexUrl: 'ws://x' }, { apiKey: 'k', cortexUrl: 'ws://x' }, { apiKey: 'k', version: '1' }]
  for (const options of bad) {
    void serve(() => new Echo(), options as unknown as ServeOptions) // nobody waits: it must stay quiet
    await expect(serve(() => new Echo(), options as unknown as ServeOptions)).rejects.toThrow(/^serve: /)
  }
  await quiet(3)
})

test('a key that is refused ends serve', async () => {
  const { url } = await socketServer((ws) => ws.close(4000, 'no such agent'))
  const inner = internals()
  await expect(serveWith(() => new Echo(), { version: '1', cortexUrl: url, apiKey: 'k' }, inner)).rejects.toThrow(/4000/)
  expect(inner.clock.nextDue()).toBeNull()
})

test('a signal that has aborted already connects nowhere', async () => {
  const { url, count } = await socketServer(() => {})
  await serveWith(() => new Echo(), { version: '1', cortexUrl: url, apiKey: 'k', signal: AbortSignal.abort() }, internals())
  await quiet()
  expect(count()).toBe(0)
})

test('an abort ends serve while it connects, and while it waits to connect again', async () => {
  const { url: silent } = await silentServer()
  const refusing = 'ws://127.0.0.1:1'
  for (const [cortexUrl, ready] of [[silent, () => true], [refusing, (clock: FakeClock) => clock.nextDue() !== null]] as const) {
    const stopping = new AbortController()
    const inner = internals()
    const over = watch(serveWith(() => new Echo(), { version: '1', cortexUrl, apiKey: 'k', signal: stopping.signal }, inner))
    await until(() => ready(inner.clock))
    await quiet(10)
    stopping.abort()
    await untilTime(inner.clock, () => over.state !== 'pending')
    expect([over.state, inner.clock.nextDue()]).toEqual(['resolved', null])
  }
})

test('an abort ends every call, onSessionEnd first, and then the connection', async () => {
  const cortex = await startCortex()
  const brains: Echo[] = []
  const gate = Promise.withResolvers<void>()
  class Slow extends Echo {
    override async onSessionEnd(session: Session): Promise<void> {
      await super.onSessionEnd(session)
      await gate.promise
    }
  }
  const { over, stop, clock } = startAgent(cortex, { brain: () => (brains.push(new Slow()), brains.at(-1)!) })
  for (const id of ['s1', 's2', 's3']) await openCall(cortex, id)
  await until(() => brains.length === 3)
  await quiet()
  stop()
  await quiet()
  expect([over.state, cortex.agentConnected('welcome'), brains.map((b) => b.ended)]).toEqual(['pending', true, [1, 1, 1]])
  gate.resolve()
  await until(() => over.state === 'resolved')
  await until(() => !cortex.agentConnected('welcome'))
  expect(clock.nextDue()).toBeNull()
})

test('an onSessionEnd that hangs holds up the end of serve for 5 s', async () => {
  const cortex = await startCortex()
  class Hanging extends Echo {
    override onSessionEnd(): Promise<void> {
      this.ended++
      return new Promise(() => {})
    }
  }
  const brain = new Hanging()
  const { over, stop, clock } = startAgent(cortex, { brain: () => brain })
  const { voice } = await openCall(cortex, 's1')
  await voice.send(new UserMessageFrame({ turnId: 2n, text: 'hi' }))
  await voice.textContaining('echo')
  stop()
  await quiet()
  await advance(clock, 4_999)
  await quiet()
  expect([brain.ended, over.state]).toEqual([1, 'pending'])
  await advance(clock, 1)
  await until(() => over.state === 'resolved')
})

test('after the connection drops, the next call is served on the new one', async () => {
  const cortex = await startCortex()
  const brains: Echo[] = []
  const { clock } = startAgent(cortex, { brain: () => (brains.push(new Echo()), brains.at(-1)!) })
  await openCall(cortex, 's1')
  await until(() => brains.length === 1)
  await quiet()
  await cortex.killAgentLeg('welcome', 1011)
  await untilTime(clock, () => brains[0]!.ended === 1 && cortex.agentConnected('welcome'))
  const { voice } = await openCall(cortex, 's2')
  await voice.send(new UserMessageFrame({ turnId: 2n, text: 'again' }))
  expect(await voice.textContaining('')).toBe('echo:again')
})

test('what a dropped connection leaves unsent does not go out on the new one', async () => {
  const cortex = await startCortex()
  let emitter!: Emitter
  class Holder extends TestAdapter {
    async handleFrame(_frame: Frame): Promise<void> {}
    override async close(): Promise<void> {
      emitter.send(new SpeechChunkFrame({ speechId: 1n, text: 'of the old call' }))
    }
  }
  const { clock } = startAgent(cortex, { factory: (given) => ((emitter = given), new Holder()) })
  const { wire } = await openCall(cortex, 's1')
  await until(() => emitter !== undefined)
  const heard = watch(wire.recv())
  await cortex.killAgentLeg('welcome', 1011)
  await untilTime(clock, () => cortex.agentConnected('welcome'))
  await quiet()
  expect(heard.state).toBe('pending')
  expect((emitter as SessionRunner).outEmpty, 'the unsent text is let go').toBe(true)
})

test('a session flooded with control frames ends alone', async () => {
  const cortex = await startCortex()
  const release = vi.spyOn(SessionRunner.prototype, 'release')
  class Busy extends Echo {
    override onFinalize(): Promise<void> {
      return new Promise(() => {})
    }
  }
  const brains: Busy[] = []
  const { clock, over } = startAgent(cortex, { brain: () => (brains.push(new Busy()), brains.at(-1)!) })
  const bad = await openCall(cortex, 'bad')
  await until(() => brains.length === 1)
  const good = await openCall(cortex, 'good')
  await bad.voice.send(new FinalizeFrame({ speechId: 1n, heardText: '' }))
  await quiet()
  for (let i = 0; i <= DEFAULT_PRIORITY_MAX; i++) await bad.voice.send(new InterruptionFrame({ throughTurn: 1n }))
  await until(() => logged('the session failed; closing it'))
  await good.voice.send(new UserMessageFrame({ turnId: 2n, text: 'fine' }))
  expect(await good.voice.textContaining('')).toBe('echo:fine')
  await untilTime(clock, () => brains[0]!.ended === 1)
  await quiet()
  expect([over.state, brains[1]!.ended, release.mock.calls.length]).toEqual(['pending', 0, 1])
  release.mockRestore()
})

test('a session that failed sends nothing more, and serve waits for its onSessionEnd', async () => {
  const cortex = await startCortex()
  const gate = Promise.withResolvers<void>()
  const events: string[] = []
  class Late extends Echo {
    override onFinalize(): Promise<void> {
      return new Promise(() => {})
    }
    override async onSessionEnd(session: Session): Promise<void> {
      session.sendRtvi('server-message', { late: true })
      // Nothing goes out any more, so no answer can come. The clock does not move here.
      await session.configure({}).catch((error: Error) => events.push(error.name))
      events.push('ending')
      await gate.promise
      events.push('ended')
    }
  }
  const { over, stop, clock } = startAgent(cortex, { brain: () => new Late() })
  const { voice, wire } = await openCall(cortex, 'bad')
  const heard = watch(wire.recv())
  await voice.send(new FinalizeFrame({ speechId: 1n, heardText: '' }))
  await quiet()
  for (let i = 0; i <= DEFAULT_PRIORITY_MAX; i++) await voice.send(new InterruptionFrame({ throughTurn: 1n }))
  await untilTime(clock, () => events.length > 0)
  await quiet()
  expect(heard.state).toBe('pending')
  stop()
  await quiet()
  expect([over.state, events]).toEqual(['pending', ['AbortError', 'ending']])
  gate.resolve()
  await until(() => over.state === 'resolved')
  expect(events).toEqual(['AbortError', 'ending', 'ended'])
})

test('a session whose init cannot be used is closed at once with the reason, and the others go on', async () => {
  const cortex = await startCortex()
  const { clock } = startAgent(cortex, { brain: () => new Echo() })
  const { voice: other } = await openCall(cortex, 'other')
  for (const [id, init, why] of [
    ['list', ['secret'], "a session's init must be a JSON object, not an array"],
    ['deep', { a: Array(2_000).fill(0).reduce((inside: unknown) => [inside], 'secret') }, "Decoder for 'session_start' failed: init is nested too deeply: at most 2,000 levels are allowed"],
  ] as const) {
    const wire = new Wire({ url: cortex.pygatoUrl(id, 'welcome') })
    onTestFinished(() => wire.close())
    await wire.start()
    const from = logs.lines.length
    await wire.send(startBytes(JSON.stringify(init)))
    const got = [new WireSerializer().deserialize(await wire.recv()), new WireSerializer().deserialize(await wire.recv())]
    expect(got).toEqual([new ErrorFrame({ code: 'protocol', message: why, fatal: true }), new EndFrame()])
    await untilTime(clock, () => logged('cortex: closed session'))
    expect(logs.lines.slice(from).filter((line) => line.level === 'ERROR').map((line) => line.message)).toEqual([`session: the call is refused: ${why}`])
  }
  await other.send(new UserMessageFrame({ turnId: 2n, text: 'hi' }))
  await other.textContaining('echo:hi')
  expect(JSON.stringify(logs.lines)).not.toContain('secret')
})

test('a request of onSessionEnd fails at once when serve stops', async () => {
  const cortex = await startCortex()
  let seen = ''
  class Asks extends Echo {
    override onSessionEnd(session: Session): Promise<void> {
      return session.configure({}).catch((error: Error) => void (seen = error.name))
    }
  }
  const { over, stop } = startAgent(cortex, { brain: () => new Asks() })
  await openCall(cortex, 's1')
  await until(() => logged('opened session'))
  await quiet()
  stop()
  // The clock stands still: nothing waited for a time limit.
  await until(() => over.state === 'resolved')
  expect(seen).toBe('AbortError')
})

test('sessions take turns on the connection', async () => {
  const got: string[] = []
  const serializer = new WireSerializer()
  let peer!: WebSocket
  const { url } = await socketServer((ws) => {
    peer = ws
    ws.on('message', (data: Buffer) => {
      const frame = serializer.deserializeMessage(data.subarray(16))
      if (frame?.frame === 'SpeechChunkFrame') got.push(frame.text)
    })
  })
  const cortex = await startCortex()
  class Chatty extends TestAdapter {
    readonly #emitter: Emitter
    constructor(emitter: Emitter) {
      super()
      this.#emitter = emitter
    }
    async handleFrame(frame: Frame): Promise<void> {
      if (!(frame instanceof UserMessageFrame)) return
      for (let i = 0; i < 20; i++) this.#emitter.send(new SpeechChunkFrame({ speechId: 1n, text: frame.text }))
    }
  }
  startAgent(cortex, { factory: (emitter) => new Chatty(emitter) }, { cortexUrl: url })
  await until(() => peer !== undefined)
  const messages = ['a', 'b'].flatMap((name, i) => {
    const id = Buffer.alloc(16, i + 1)
    return [new SessionStartFrame({ turnId: 1n, sessionId: name }), new UserMessageFrame({ turnId: 2n, text: name })].map(
      (frame) => Buffer.concat([id, serializer.serialize(frame)]),
    )
  })
  for (const message of messages) peer.send(message)
  await until(() => got.length === 40)
  // Before the first is done, the second has had its share.
  const share = got.slice(0, got.lastIndexOf('a')).filter((name) => name === 'b').length
  expect(share).toBeGreaterThan(10)
})

test('a broken message, and one for nobody, do no harm', async () => {
  const serializer = new WireSerializer()
  let peer!: WebSocket
  let answers = 0
  const { url } = await socketServer((ws) => {
    peer = ws
    ws.on('message', () => answers++)
  })
  const cortex = await startCortex()
  const { over } = startAgent(cortex, { brain: () => new Echo() }, { cortexUrl: url })
  await until(() => peer !== undefined)
  const id = Buffer.alloc(16, 7)
  const send = (frame: Frame) => peer.send(Buffer.concat([id, serializer.serialize(frame)]))
  peer.send(Buffer.concat([id, Buffer.from([0xff, 0xff])]))
  send(new EndFrame())
  send(new SessionStartFrame({ turnId: 1n, sessionId: 's' }))
  send(new UserMessageFrame({ turnId: 2n, text: 'x' }))
  await until(() => answers === 3)
  expect([over.state, logged('malformed payload, skipping'), logged('dropping EndFrame for unknown session')]).toEqual(['pending', true, true])
})

test('a message that is text, or names no session, ends serve with a logged error, as in Python', async () => {
  for (const message of ['text', Buffer.alloc(3)]) {
    const cortex = await startCortex()
    const { url } = await socketServer((ws) => ws.send(message))
    const { over } = startAgent(cortex, { brain: () => new Echo() }, { cortexUrl: url })
    await until(() => over.state !== 'pending')
    expect(over.state).toBe('resolved')
    expect(logs.lines.at(-1)).toMatchObject({ level: 'ERROR', message: 'cortex: wire.recv failed; stopping' })
  }
})

test('no listener stays on a signal that is used again', async () => {
  const { signal } = new AbortController()
  const added = vi.spyOn(signal, 'addEventListener')
  const removed = vi.spyOn(signal, 'removeEventListener')
  const { url } = await socketServer((ws) => ws.close(4000))
  await serveWith(() => new Echo(), { version: '1', cortexUrl: url, apiKey: 'k', signal }, internals()).catch(() => {})
  await round()
  expect(removed.mock.calls.length).toBe(added.mock.calls.length)
  expect(added.mock.calls.length).toBeGreaterThan(0)
})
