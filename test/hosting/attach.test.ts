/** `attach` on a real `node:http` server: who gets in, how a call ends, and what stays afterwards. */
import { createServer, request as httpRequest, type Server } from 'node:http'
import { connect as tcp, type Socket } from 'node:net'
import { Duplex } from 'node:stream'
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type Session, type Speaking, type UserMessage } from '../../src/index.ts'
import { attach, attachWith } from '../../src/hosting/attach.ts'
import type { AttachOptions } from '../../src/hosting/options.ts'
import { EndFrame, SessionStartFrame, UserMessageFrame, type Frame } from '../../src/wire/frames.ts'
import { WireSerializer } from '../../src/wire/serializer.ts'
import { MAX_MESSAGE_BYTES } from '../../src/wire/transport.ts'
import { advance, httpServer, quiet, until } from '../support/net.ts'
import { captureLogs } from '../support/session.ts'

const wire = new WireSerializer()

class Echo extends Brain {
  ended = 0
  override greet(): string {
    return 'hi'
  }
  override async *onUserMessage(_session: Session, msg: UserMessage): Speaking {
    yield new SpeechStart()
    yield new SpeechChunk(`${msg.text.length}`)
    yield new SpeechEnd()
  }
  override async onSessionEnd(_session: Session): Promise<void> {
    this.ended++
  }
}

/** Says more than the buffers of a socket hold. */
class Loud extends Echo {
  override async *onUserMessage(): Speaking {
    yield new SpeechStart()
    for (let i = 0; i < 200; i++) yield new SpeechChunk('x'.repeat(200_000))
    yield new SpeechEnd()
  }
}

let logs: ReturnType<typeof captureLogs>
beforeEach(() => void (logs = captureLogs()))
afterEach(() => logs.stop())

async function host(options: { signal?: AbortSignal; brain?: () => Echo } = {}) {
  const { server, port } = await httpServer(createServer((_request, response) => void response.end('the app')))
  const clock = new FakeClock()
  const brains: Echo[] = []
  const brain = () => (brains.push((options.brain ?? (() => new Echo()))()), brains.at(-1)!)
  attachWith(server, { path: '/brain', brain, allowUnverified: true, signal: options.signal }, { clock })
  return { server, port, clock, brains }
}

/** The voice side, as a bare socket. */
class Call {
  readonly ws: WebSocket
  readonly frames: Frame[] = []
  closed: { code: number; reason: string } | null = null
  /** The status of an answer that is not a WebSocket's. */
  refused: number | undefined
  constructor(port: number, path = '/brain?session_id=s') {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}${path}`)
    this.ws.on('error', () => {})
    this.ws.on('unexpected-response', (request, response) => {
      this.refused = response.statusCode
      request.destroy()
    })
    this.ws.on('message', (data: Buffer) => this.frames.push(wire.deserializeMessage(data)!))
    this.ws.on('close', (code, reason) => (this.closed = { code, reason: reason.toString() }))
    onTestFinished(() => this.ws.terminate())
  }
  async open(): Promise<this> {
    await until(() => this.ws.readyState !== WebSocket.CONNECTING)
    return this
  }
  send(...frames: Frame[]): void {
    for (const frame of frames) this.ws.send(wire.serialize(frame))
  }
  /** Opens, starts the session and hears the greeting. */
  async begin(): Promise<this> {
    await this.open()
    this.send(new SessionStartFrame({ sessionId: 's', turnId: 1n }))
    await until(() => this.frames.some((f) => f.frame === 'SpeechEndFrame'))
    return this
  }
}

/** The connections that the server still has. */
const connections = (server: Server): Promise<number> =>
  new Promise((resolve, reject) => server.getConnections((error, count) => (error ? reject(error) : resolve(count))))

async function untilNoneLeft(server: Server): Promise<void> {
  while ((await connections(server)) > 0) await quiet(1)
}

test('a call runs, and after its End the socket is closed with 1000 and nothing is left', async () => {
  const { server, port, clock, brains } = await host()
  const call = await new Call(port).begin()
  call.send(new EndFrame())
  await until(() => call.closed !== null)
  expect([call.closed, brains[0]!.ended]).toEqual([{ code: 1000, reason: '' }, 1])
  await untilNoneLeft(server)
  expect(clock.nextDue()).toBeNull()
})

test('the first messages arrive also when they come right behind the handshake', async () => {
  const { port, brains } = await host()
  const call = new Call(port)
  call.ws.once('open', () => call.send(new SessionStartFrame({ sessionId: 's', turnId: 1n })))
  await until(() => call.frames.some((f) => f.frame === 'SpeechEndFrame'))
  expect(brains).toHaveLength(1)
})

test('a caller that hangs up ends the call', async () => {
  const { server, port, clock, brains } = await host()
  for (const leave of [(ws: WebSocket) => ws.close(), (ws: WebSocket) => ws.terminate()]) {
    leave((await new Call(port).begin()).ws)
    await until(() => brains.at(-1)!.ended === 1)
  }
  await untilNoneLeft(server)
  expect(clock.nextDue()).toBeNull()
})

test('a connection that names no session is accepted and closed with 1008', async () => {
  const { server, port, clock, brains } = await host()
  for (const path of ['/brain', '/brain?', '/brain?session_id=']) {
    const call = new Call(port, path)
    await until(() => call.closed !== null)
    expect(call.closed).toEqual({ code: 1008, reason: 'expected ?session_id=' })
  }
  expect(brains).toEqual([])
  await untilNoneLeft(server)
  expect(clock.nextDue()).toBeNull()
})

test('a connection without a good token is accepted and closed with 4000', async () => {
  const { server, port } = await httpServer()
  const clock = new FakeClock()
  attachWith(server, { path: '/brain', brain: () => new Echo(), expectAgent: 'mine' }, { clock })
  const call = new Call(port)
  await until(() => call.closed !== null)
  expect(call.closed).toEqual({ code: 4000, reason: 'unauthorized' })
  await untilNoneLeft(server)
  expect(clock.nextDue()).toBeNull()
})

test('a refused caller that never answers the close is dropped after 10 s', async () => {
  const { server, port, clock } = await host()
  const socket = tcp(port, '127.0.0.1')
  onTestFinished(() => void socket.destroy())
  let answer = ''
  socket.on('data', (data) => (answer += data.toString('latin1')))
  socket.on('error', () => {})
  socket.write(handshake('/brain'))
  await until(() => answer.includes('expected ?session_id='))
  await advance(clock, 9_999)
  await quiet()
  expect(await connections(server)).toBe(1)
  await advance(clock, 1)
  await untilNoneLeft(server)
  expect(clock.nextDue()).toBeNull()
})

test('a refused caller that breaks the protocol does not end the process', async () => {
  const { server, port } = await host()
  const socket = tcp(port, '127.0.0.1')
  let answer = ''
  socket.on('data', (data) => (answer += data.toString('latin1')))
  socket.on('error', () => {})
  socket.write(handshake('/brain'))
  await until(() => answer.includes('expected ?session_id='))
  socket.write(Buffer.from([0xff, 0xff, 0xff, 0xff]))
  await untilNoneLeft(server)
})

const handshake = (path: string) =>
  `GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
  'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n'

test('a message larger than 1 MiB ends that call only; one of 1 MiB is read', async () => {
  const { port, brains } = await host()
  const other = await new Call(port).begin()
  const call = await new Call(port).begin()
  const room = MAX_MESSAGE_BYTES - wire.serialize(new UserMessageFrame({ turnId: 2n, text: 'x'.repeat(1_000_000) })).length
  const largest = new UserMessageFrame({ turnId: 2n, text: 'x'.repeat(1_000_000 + room) })
  expect(wire.serialize(largest)).toHaveLength(MAX_MESSAGE_BYTES)
  call.send(largest)
  await until(() => call.frames.some((f) => f.frame === 'SpeechChunkFrame' && f.text === `${1_000_000 + room}`))
  call.ws.send(Buffer.alloc(MAX_MESSAGE_BYTES + 1))
  await until(() => call.closed !== null)
  expect(call.closed!.code).toBe(1009)
  await until(() => brains[1]!.ended === 1)
  other.send(new UserMessageFrame({ turnId: 2n, text: 'abc' }))
  await until(() => other.frames.some((f) => f.frame === 'SpeechChunkFrame' && f.text === '3'))
})

test('a caller that breaks the protocol, or resets the connection, ends nothing but its call', async () => {
  const { server, port, brains } = await host()
  const rude: ((socket: Socket) => void)[] = [
    (socket) => socket.write(Buffer.from([0xff, 0xff, 0xff, 0xff])),
    (socket) => socket.resetAndDestroy(),
    (socket) => socket.destroy(),
  ]
  for (const [i, act] of rude.entries()) {
    const socket = tcp(port, '127.0.0.1')
    socket.on('error', () => {})
    let open = false
    socket.on('data', () => (open = true))
    socket.write(handshake(`/brain?session_id=s${i}`))
    await until(() => open)
    act(socket)
    // Vitest fails the run for an exception or rejection that nobody caught.
    await untilNoneLeft(server)
  }
  expect(brains).toHaveLength(rude.length)
  await new Call(port).begin()
})

describe('pings', () => {
  /** A peer that vanished: its end of the connection is open, and answers nothing. */
  async function silentCall(port: number, brains: Echo[]): Promise<void> {
    const before = brains.length
    const socket = tcp(port, '127.0.0.1')
    onTestFinished(() => void socket.destroy())
    socket.on('error', () => {})
    socket.on('data', () => {})
    socket.write(handshake('/brain?session_id=silent'))
    await until(() => brains.length > before)
    // Its SessionStart, masked with zeros, so that there is a session to end.
    const start = wire.serialize(new SessionStartFrame({ sessionId: 'silent', turnId: 1n }))
    socket.write(Buffer.concat([Buffer.from([0x82, 0x80 | start.length, 0, 0, 0, 0]), start]))
    await quiet()
  }

  test('a silent peer is dropped 20 s after a ping, and onSessionEnd runs', async () => {
    const { server, port, clock, brains } = await host()
    await silentCall(port, brains)
    await advance(clock, 39_999)
    await quiet()
    expect([await connections(server), brains[0]!.ended]).toEqual([1, 0])
    await advance(clock, 1)
    await until(() => brains[0]!.ended === 1)
    await untilNoneLeft(server)
    expect(clock.nextDue()).toBeNull()
  })

  test('a peer that answers and says nothing stays, and no ping follows its call', async () => {
    const { server, port, clock, brains } = await host()
    const call = await new Call(port).begin()
    let pings = 0
    call.ws.on('ping', () => pings++)
    for (let minute = 0; minute < 10; minute++) {
      for (let i = 0; i < 3; i++) {
        const before = pings
        await advance(clock, 20_000)
        await until(() => pings > before)
        await quiet() // the answer
      }
    }
    expect([pings, call.closed, brains[0]!.ended]).toEqual([30, null, 0])
    call.send(new EndFrame())
    await until(() => call.closed !== null)
    await untilNoneLeft(server)
    expect(clock.nextDue()).toBeNull()
    await advance(clock, 60_000)
    expect(pings).toBe(30)
  })

  test('a peer that stopped reading in the middle of a call is found by them too', async () => {
    const { server, port, clock, brains } = await host({ brain: () => new Loud() })
    const call = await new Call(port).begin()
    await advance(clock, 10_000)
    call.ws.pause()
    call.send(new UserMessageFrame({ turnId: 2n, text: 'go' }))
    await quiet(200)
    await advance(clock, 30_000)
    await until(() => brains[0]!.ended === 1)
    expect(logs.lines.filter((line) => line.level === 'WARNING').map((line) => line.message)).toContain(
      'wire: no answer to a ping; dropping the connection',
    )
    await untilNoneLeft(server)
    expect(clock.nextDue()).toBeNull()
  })
})

test('a peer that stopped reading cannot hold its call open', async () => {
  const { server, port, clock, brains } = await host({ brain: () => new Loud() })
  const call = await new Call(port).begin()
  call.ws.pause()
  call.send(new UserMessageFrame({ turnId: 2n, text: 'go' }))
  await quiet(200) // the socket's own buffers fill up
  call.send(new EndFrame())
  await until(() => brains[0]!.ended === 1)
  await advance(clock, 4_999)
  await quiet()
  expect(await connections(server)).toBe(1)
  await advance(clock, 1)
  await untilNoneLeft(server)
  expect(clock.nextDue()).toBeNull()
})

describe('other paths', () => {
  test('a plain request is still the app’s', async () => {
    const { port } = await host()
    for (const path of ['/', '/brain']) {
      const text = await new Promise<string>((resolve) =>
        httpRequest({ port, host: '127.0.0.1', path }, (response) => {
          let body = ''
          response.on('data', (data) => (body += data)).on('end', () => resolve(body))
        }).end(),
      )
      expect(text).toBe('the app')
    }
  })

  /** What a request that asks for another protocol is answered: curl sends this for `--http2`. */
  async function askForH2c(port: number, path: string): Promise<string> {
    const socket = tcp(port, '127.0.0.1')
    onTestFinished(() => void socket.destroy())
    let answer = ''
    let over = false
    socket.on('error', () => {})
    socket.on('data', (data) => (answer += data.toString()))
    socket.on('close', () => (over = true))
    socket.write(
      `GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade, HTTP2-Settings\r\nUpgrade: h2c\r\nHTTP2-Settings: AAMAAABk\r\n\r\n`,
    )
    await until(() => over || answer.includes('the app') || answer.includes('404') || answer.includes('theirs'))
    return answer
  }

  test('a request that asks for another protocol reaches the app, on every path', async () => {
    const { port } = await host()
    for (const path of ['/', '/brain']) {
      const answer = await askForH2c(port, path)
      expect(answer).toMatch(/^HTTP\/1\.1 200 /)
      expect(answer).toContain('the app')
    }
    await new Call(port).begin()
  })

  test('the app’s own upgrade listener still gets every upgrade, as without attach', async () => {
    const { server, port } = await host()
    server.on('upgrade', (request, socket) => {
      if (request.headers.upgrade === 'h2c') socket.end('HTTP/1.1 418 theirs\r\nConnection: close\r\n\r\n')
    })
    expect(await askForH2c(port, '/')).toContain('418 theirs')
    await new Call(port).begin()
  })

  test('the app’s own rule for upgrades is kept, and is back after an abort', async () => {
    const asked: string[] = []
    const rule = (request: { url?: string | undefined }) => (asked.push(request.url!), request.url !== '/plain')
    const { server: plainServer, port } = await httpServer(createServer((_request, response) => void response.end('the app')))
    // The types of Node know it as an option of `createServer` only.
    const server = plainServer as Server & { shouldUpgradeCallback: unknown }
    server.shouldUpgradeCallback = rule
    const stopping = new AbortController()
    const options = { brain: () => new Echo(), allowUnverified: true, signal: stopping.signal } as const
    attach(server, { ...options, path: '/brain' })
    attach(server, { ...options, path: '/second' })
    await new Call(port).begin()
    const plain = new Call(port, '/plain')
    await until(() => plain.refused !== undefined)
    expect([plain.refused, asked]).toEqual([200, ['/brain?session_id=s', '/plain']])
    stopping.abort()
    expect(server.shouldUpgradeCallback).toBe(rule)

    const again = new AbortController()
    attach(server, { ...options, path: '/brain', signal: again.signal })
    const later = () => true
    server.shouldUpgradeCallback = later
    again.abort()
    expect(server.shouldUpgradeCallback).toBe(later)
  })

  test('an upgrade that nobody answers gets 404', async () => {
    const { server, port, brains } = await host()
    for (const path of ['/', '/brain/', '/brain/x?session_id=s', '/other?/brain']) {
      const call = new Call(port, path)
      await until(() => call.refused !== undefined)
      expect(call.refused, path).toBe(404)
    }
    await untilNoneLeft(server)
    expect(brains).toEqual([])
  })

  test('an upgrade that gets 404 cannot keep its connection, nor end the process with an error', async () => {
    const { server, port } = await host()
    // It never closes its own half.
    const socket = tcp({ port, host: '127.0.0.1', allowHalfOpen: true })
    onTestFinished(() => void socket.destroy())
    socket.on('error', () => {})
    let answer = ''
    socket.on('data', (data) => (answer += data.toString()))
    socket.write(handshake('/other'))
    await until(() => answer.startsWith('HTTP/1.1 404 '))
    await untilNoneLeft(server)

    const broken = new Duplex({ read() {}, write: (_data, _encoding, done) => done(new Error('reset')) })
    server.emit('upgrade', { url: '/other', headers: {} }, broken, Buffer.alloc(0))
    await until(() => broken.destroyed)
    await quiet(3)
  })

  test('an upgrade is left to the app’s own listener when it has one', async () => {
    const { server, port } = await host()
    const own = new WebSocketServer({ noServer: true })
    server.on('upgrade', (request, socket, head) => {
      if (request.url === '/chat') own.handleUpgrade(request, socket, head, (ws) => ws.close(4242))
    })
    const chat = new Call(port, '/chat')
    await until(() => chat.closed !== null)
    expect(chat.closed!.code).toBe(4242)
    await new Call(port).begin()
  })

  test('several brains share one server, each on its own path', async () => {
    const { server, port } = await host()
    const second = new Echo()
    attach(server, { path: '/second', brain: () => second, allowUnverified: true })
    expect(server.listenerCount('upgrade')).toBe(1)
    await new Call(port).begin()
    const call = await new Call(port, '/second?session_id=s').begin()
    call.send(new EndFrame())
    await until(() => second.ended === 1)
    expect(() => attach(server, { path: '/second', brain: () => second, allowUnverified: true })).toThrow(/already/)
  })
})

test('a mistake in the options is thrown at once, and attaches nothing', async () => {
  const { server } = await httpServer()
  const good = { path: '/brain', brain: () => new Echo(), allowUnverified: true }
  const bad = [
    { ...good, allowUnverified: false },
    { ...good, expectAgent: [] },
    { ...good, allowUnverified: undefined, expectAgent: 'mine', publicKeys: [] },
    { ...good, path: 'brain' },
    { ...good, path: '/brain?x' },
    { ...good, path: undefined },
    { ...good, brain: new Echo() },
  ]
  for (const options of bad) expect(() => attach(server, options as unknown as AttachOptions)).toThrow()
  expect(server.listenerCount('upgrade')).toBe(0)
})

describe('signal', () => {
  class Slow extends Echo {
    readonly gate = Promise.withResolvers<void>()
    override async onSessionEnd(session: Session): Promise<void> {
      await super.onSessionEnd(session)
      await this.gate.promise
    }
  }

  test('an abort closes every running call after its onSessionEnd, and lets no new one in', async () => {
    const stopping = new AbortController()
    const { server, port, clock, brains } = await host({ signal: stopping.signal, brain: () => new Slow() })
    const warnings: unknown[] = []
    const note = (warning: unknown) => void warnings.push(warning)
    process.on('warning', note)
    onTestFinished(() => void process.off('warning', note))
    const calls = [new Call(port)]
    await calls[0]!.begin()
    for (let i = 1; i < 12; i++) calls.push(await new Call(port).begin())

    stopping.abort()
    expect(server.listenerCount('upgrade')).toBe(0)
    await quiet()
    expect(brains.map((brain) => brain.ended)).toEqual(calls.map(() => 1))
    expect(calls.every((call) => call.closed === null)).toBe(true)
    const late = new Call(port)
    await until(() => late.ws.readyState === WebSocket.CLOSED || late.refused !== undefined)

    ;(brains[3] as Slow).gate.resolve()
    await until(() => calls[3]!.closed !== null)
    expect(calls.filter((call) => call.closed !== null)).toEqual([calls[3]])
    for (const brain of brains) (brain as Slow).gate.resolve()
    await until(() => calls.every((call) => call.closed !== null))
    expect(new Set(calls.map((call) => call.closed!.code))).toEqual(new Set([1000]))
    expect([brains.length, warnings]).toEqual([12, []])
    server.closeIdleConnections()
    await untilNoneLeft(server)
    expect(clock.nextDue()).toBeNull()
  })

  test('a call that is over leaves no listener on the signal', async () => {
    const { signal } = new AbortController()
    const added = vi.spyOn(signal, 'addEventListener')
    const removed = vi.spyOn(signal, 'removeEventListener')
    const { server, port } = await host({ signal })
    const own = added.mock.calls.length
    const call = await new Call(port).begin()
    const listeners = added.mock.calls.slice(own)
    expect(listeners).not.toEqual([])
    expect(removed.mock.calls).toEqual([])
    call.send(new EndFrame())
    await until(() => call.closed !== null)
    await untilNoneLeft(server)
    expect(removed.mock.calls.map(([type, listener]) => [type, listener])).toEqual(listeners.map(([type, listener]) => [type, listener]))
  })

  test('an abort closes a call that is just connecting', async () => {
    const stopping = new AbortController()
    const { server, port, clock, brains } = await host({ signal: stopping.signal })
    // It aborts inside the upgrade itself, before the caller knows that it is connected.
    server.prependListener('upgrade', () => queueMicrotask(() => stopping.abort()))
    const call = new Call(port)
    await until(() => call.closed !== null)
    expect([call.closed!.code, brains.length]).toEqual([1000, 1])
    await untilNoneLeft(server)
    expect(clock.nextDue()).toBeNull()
  })

  test('an abort that comes before the session has said anything closes the call too', async () => {
    const stopping = new AbortController()
    const { port, brains } = await host({ signal: stopping.signal })
    const call = await new Call(port).open()
    await until(() => brains.length === 1)
    stopping.abort()
    await until(() => call.closed !== null)
    // No session began, so there is none to end.
    expect([call.closed!.code, brains[0]!.ended]).toEqual([1000, 0])
  })

  test('an onSessionEnd that hangs holds its socket for 5 s', async () => {
    const stopping = new AbortController()
    const { server, port, clock, brains } = await host({ signal: stopping.signal, brain: () => new Slow() })
    const call = await new Call(port).begin()
    stopping.abort()
    await until(() => brains[0]!.ended === 1)
    await advance(clock, 4_999)
    await quiet()
    expect(call.closed).toBeNull()
    await advance(clock, 1)
    await until(() => call.closed !== null)
    await untilNoneLeft(server)
    expect(clock.nextDue()).toBeNull()
  })

  test('a signal that has aborted already attaches nothing', async () => {
    const { server } = await host({ signal: AbortSignal.abort() })
    expect(server.listenerCount('upgrade')).toBe(0)
  })

  test('the path is free again after an abort, and other paths stay', async () => {
    const stopping = new AbortController()
    const { server, port } = await host({ signal: stopping.signal })
    const options = { brain: () => new Echo(), allowUnverified: true } as const
    attach(server, { ...options, path: '/second' })
    stopping.abort()
    await new Call(port, '/second?session_id=s').begin()
    attach(server, { ...options, path: '/brain' })
    await new Call(port).begin()
  })
})
