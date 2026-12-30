/**
 * Connecting again, keepalive and closing, over real sockets with a clock of our own. Ports
 * `wire/test_wire_reconnect.py`; the rest is what `websockets` does for Python and `ws` does not for us.
 */
import { createServer } from 'node:http'
import { expect, onTestFinished, test } from 'vitest'
import type { WebSocket } from 'ws'
import { MultiplexedWire, PermanentClose, Wire, WireClosed, type WireConfig } from '../../src/wire/index.ts'
import { MAX_MESSAGE_BYTES } from '../../src/wire/transport.ts'
import { captureLogs } from '../support/session.ts'
import { advance, clockFor, fireNext, httpServer, quiet, silentServer, socketServer, until, watch } from '../support/net.ts'

const text = (payload: Uint8Array) => Buffer.from(payload).toString()

function open(config: WireConfig, onReconnect?: () => Promise<void> | void) {
  const { lines, stop } = captureLogs()
  onTestFinished(stop)
  const internals = clockFor()
  const wire = Wire.withInternals(config, onReconnect, internals)
  onTestFinished(async () => {
    const closed = wire.close()
    if (internals.clock.nextDue() !== null) await advance(internals.clock, 10_000)
    await closed
    expect(internals.clock.nextDue(), 'a timer was left').toBeNull()
  })
  return { wire, clock: internals.clock, lines }
}

/** What the waits between attempts are, for a server that is not there. */
async function delays(config: Partial<WireConfig>, random: number, attempts: number): Promise<number[]> {
  const { lines, stop } = captureLogs()
  onTestFinished(stop)
  const { clock } = clockFor()
  const wire = Wire.withInternals({ url: 'ws://127.0.0.1:1', ...config }, null, { clock, random: () => random })
  const start = watch(wire.start())
  const seen: number[] = []
  for (let i = 0; i < attempts; i++) {
    await until(() => lines.length > i)
    await quiet(3)
    seen.push(Math.round(fireNext(clock)))
  }
  expect(start.state).toBe('pending')
  await wire.close()
  return seen
}

test('a transient close connects again, calls back once, and carries on', async () => {
  const received: string[] = []
  const { url, count } = await socketServer((ws, _headers, n) => {
    ws.on('message', (data: Buffer) => received.push(data.toString()))
    if (n > 1) return
    ws.send(Buffer.from('first-payload'))
    ws.close(4001, 'agent_gone')
  })
  let reconnects = 0
  const { wire } = open({ url }, () => void reconnects++)
  await wire.start()
  expect(text(await wire.recv())).toBe('first-payload')
  // Nobody receives, so the sender notices the drop, connects, and sends on the new socket.
  await wire.send(Buffer.from('second'))
  await until(() => received.length > 0)
  expect([received, reconnects, count()]).toEqual([['second'], 1, 2])
})

test('a close with 4000 is final', async () => {
  const { url, count } = await socketServer((ws) => ws.close(4000, 'no_agent'))
  const { wire, clock } = open({ url })
  await wire.start()
  const error = await wire.recv().catch((e: unknown) => e)
  expect(error).toBeInstanceOf(PermanentClose)
  expect(error).toMatchObject({ code: 4000, reason: 'no_agent' })
  await expect(wire.send(Buffer.from('x'))).rejects.toBe(error)
  await quiet()
  expect([count(), clock.nextDue()]).toEqual([1, null])
})

test.each([1000, 1001, 1003, 1008, 1011, 4001, 4003])('a close with %i is not final', async (code) => {
  const { url, count } = await socketServer((ws, _headers, n) => {
    if (n === 1) ws.close(code)
    else ws.send(Buffer.from('back'))
  })
  const { wire } = open({ url })
  await wire.start()
  expect(text(await wire.recv())).toBe('back')
  expect(count()).toBe(2)
})

test('without a server the waits double up to the longest one', async () => {
  expect(await delays({ backoffJitter: 0 }, 0, 12)).toEqual(
    [100, 200, 400, 800, 1600, 3200, 6400, 12_800, 25_600, 51_200, 60_000, 60_000],
  )
  expect(await delays({ backoffJitter: 0, initialBackoffMs: 50, maxBackoffMs: 200, backoffMultiplier: 3 }, 0, 4))
    .toEqual([50, 150, 200, 200])
})

test('each wait is up to a tenth shorter or longer', async () => {
  expect(await delays({}, 0, 3)).toEqual([90, 180, 360])
  expect(await delays({}, 0.5, 3)).toEqual([100, 200, 400])
  expect(await delays({}, 1 - 2 ** -53, 3)).toEqual([110, 220, 440])
})

test('the waits start over after each success', async () => {
  let refuse = false
  const server = createServer()
  const { server: sockets } = await socketServer(() => {})
  let current: WebSocket | null = null
  server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => {})
    if (refuse) socket.destroy()
    else sockets.handleUpgrade(request, socket, head, (ws) => (current = ws))
  })
  const { port } = await httpServer(server)
  const { wire, clock, lines } = open({ url: `ws://127.0.0.1:${port}` })
  await wire.start()
  const failures = () => lines.filter((line) => line.message.includes('failed'))
  const received = watch(wire.recv())
  for (const round of [1, 2]) {
    refuse = true
    current!.terminate()
    await until(() => failures().length === 3 * round - 2)
    expect(fireNext(clock)).toBe(100)
    await until(() => failures().length === 3 * round - 1)
    expect(fireNext(clock)).toBe(200)
    await until(() => failures().length === 3 * round)
    refuse = false
    current = null
    expect(fireNext(clock)).toBe(400)
    await until(() => current !== null)
  }
  expect(received.state).toBe('pending')
})

test('the headers are asked again at every attempt', async () => {
  const seen: unknown[] = []
  const { url } = await socketServer((ws, headers, n) => {
    seen.push([headers['x-fixed'], headers.authorization])
    if (n < 3) ws.close(4001)
    else ws.send(Buffer.from('ok'))
  })
  let asked = 0
  const headersProvider = () => ({ Authorization: `Bearer ${++asked}` })
  const { wire } = open({ url, headers: { 'X-Fixed': 'a', Authorization: 'never' }, headersProvider })
  await wire.start()
  await wire.recv()
  expect(seen).toEqual([['a', 'Bearer 1'], ['a', 'Bearer 2'], ['a', 'Bearer 3']])
})

test('what headersProvider throws is not an attempt that failed', async () => {
  const oops = new Error('no token')
  const first = open({ url: 'ws://127.0.0.1:1', headersProvider: () => { throw oops } })
  await expect(first.wire.start()).rejects.toBe(oops)
  expect(first.clock.nextDue()).toBeNull()

  const { url } = await socketServer((ws) => ws.close(4001))
  let asked = 0
  const later = open({ url, headersProvider: () => { if (++asked > 1) throw oops; return {} } })
  await later.wire.start()
  await expect(later.wire.recv()).rejects.toBe(oops)
  expect(later.clock.nextDue()).toBeNull()
})

test('an attempt that gets no answer ends after connectTimeoutMs', async () => {
  const server = createServer()
  let asked = 0
  server.on('upgrade', (_request, socket) => {
    asked++
    socket.on('error', () => {})
  })
  const { port } = await httpServer(server)
  const { wire, clock, lines } = open({ url: `ws://127.0.0.1:${port}`, connectTimeoutMs: 700 })
  const start = watch(wire.start())
  await until(() => asked === 1)
  expect(fireNext(clock)).toBe(700)
  await until(() => lines.length > 0)
  expect(lines[0]).toMatchObject({ level: 'WARNING', message: 'wire: connect attempt 1 failed (timed out); retrying in 0.10s' })
  await quiet(3)
  expect(fireNext(clock)).toBe(100)
  await until(() => asked === 2)
  expect(start.state).toBe('pending')
})

test('an address that is wrong is tried again, as in Python', async () => {
  const { wire, clock, lines } = open({ url: 'nonsense' })
  void wire.start()
  await until(() => lines.length > 0)
  expect(lines[0]?.message).toMatch(/attempt 1 failed \(Invalid URL/)
  await quiet(3)
  fireNext(clock)
  await until(() => lines.length > 1)
})

test('a redirect is followed, as in Python', async () => {
  const { url } = await socketServer((ws) => ws.send(Buffer.from('here')))
  const server = createServer()
  server.on('upgrade', (_request, socket) => {
    socket.end(`HTTP/1.1 307 Moved\r\nLocation: ${url}\r\nContent-Length: 0\r\n\r\n`)
  })
  const { port } = await httpServer(server)
  const { wire } = open({ url: `ws://127.0.0.1:${port}` })
  await wire.start()
  expect(text(await wire.recv())).toBe('here')
})

test('a wss address goes through the proxy that the environment names, as in Python', async () => {
  const asked: string[] = []
  const proxy = createServer()
  proxy.on('connect', (request, socket) => {
    asked.push(request.url ?? '')
    socket.on('error', () => {})
    socket.end('HTTP/1.1 502 No\r\n\r\n')
  })
  const { port } = await httpServer(proxy)
  const before = { ...process.env }
  onTestFinished(() => void (process.env = before))
  for (const name of ['HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy']) delete process.env[name]
  process.env['HTTPS_PROXY'] = `http://127.0.0.1:${port}`
  const { wire, lines } = open({ url: 'wss://relay.invalid/agent' })
  void wire.start()
  await until(() => lines.length > 0)
  expect(asked).toEqual(['relay.invalid:443'])
})

// ─── A dead or hostile peer ─────────────────────────────────────────────────

test('a peer that answers pings is kept, and one that does not is dropped after 20 + 20 seconds', async () => {
  let pings = 0
  let answer = true
  const { url, count } = await socketServer((ws) => {
    ws.on('ping', () => pings++)
    const pong = ws.pong.bind(ws)
    ws.pong = ((...args: Parameters<typeof pong>) => { if (answer) pong(...args) }) as typeof ws.pong
  })
  const { wire, clock, lines } = open({ url })
  await wire.start()
  const received = watch(wire.recv())
  for (let i = 1; i <= 3; i++) {
    expect(fireNext(clock)).toBe(20_000)
    await until(() => pings === i)
    // The pong took no time, and the next ping comes 20 s after it.
    await until(() => clock.nextDue() === clock.now() + 20_000)
    await quiet(5)
  }
  answer = false
  expect(fireNext(clock)).toBe(20_000)
  await until(() => pings === 4)
  await quiet()
  expect(count()).toBe(1)
  expect(fireNext(clock)).toBe(20_000)
  await until(() => count() === 2)
  expect(lines.some((line) => line.level === 'WARNING' && line.message.includes('no answer to a ping'))).toBe(true)
  expect(received.state).toBe('pending')
})

test('close does not wait for ever for a peer that does not answer', async () => {
  const { url } = await silentServer()
  const { wire, clock } = open({ url })
  await wire.start()
  const closed = watch(wire.close())
  await quiet()
  expect(closed.state).toBe('pending')
  expect(fireNext(clock)).toBe(10_000)
  await until(() => closed.state === 'resolved')
})

test('a send that is stuck in a full socket ends with close', async () => {
  const { url, sockets } = await silentServer()
  const { wire, clock } = open({ url })
  await wire.start()
  await until(() => sockets.length === 1)
  const big = new Uint8Array(64 * 1024 * 1024)
  const [stuck, next] = [watch(wire.send(big)), watch(wire.send(big))]
  await quiet()
  expect(stuck.state).toBe('pending')
  const closed = wire.close()
  await until(() => next.state !== 'pending')
  expect([stuck.error, next.error]).toEqual([expect.any(WireClosed), expect.any(WireClosed)])
  fireNext(clock)
  await closed
})

test('a message of 1 MiB is read, and a larger one ends the connection, as in Python', async () => {
  const codes: number[] = []
  const { url } = await socketServer((ws, _headers, n) => {
    ws.on('close', (code) => codes.push(code))
    ws.send(new Uint8Array(MAX_MESSAGE_BYTES + (n === 1 ? 1 : 0)))
  })
  const { wire } = open({ url })
  await wire.start()
  expect(await wire.recv()).toHaveLength(MAX_MESSAGE_BYTES)
  await until(() => codes.length > 0)
  expect(codes).toEqual([1009])
})

test('no compression is offered', async () => {
  let offered: unknown
  const { url } = await socketServer((_ws, headers) => (offered = headers['sec-websocket-extensions']))
  await open({ url }).wire.start()
  await quiet(5)
  expect(offered).toBeUndefined()
})

test('messages that nobody reads stop the socket, not the process memory', async () => {
  let sent = 0
  const { url } = await socketServer((ws) => {
    const more = () => void (sent < 2000 && ws.send(new Uint8Array(64 * 1024).fill(sent % 256), () => { sent++; more() }))
    more()
  })
  const { wire } = open({ url })
  await wire.start()
  await quiet(400)
  // The kernel's buffers take some megabytes; the rest waits at the sender.
  expect(sent).toBeLessThan(1000)
  for (let i = 0; i < 2000; i++) expect((await wire.recv())[0]).toBe(i % 256)
})

// ─── Order ──────────────────────────────────────────────────────────────────

test('messages keep their order over a drop, and one that was not sent goes again', async () => {
  const received: string[] = []
  let current: WebSocket | null = null
  const { url } = await socketServer((ws) => {
    current = ws
    ws.on('message', (data: Buffer) => received.push(data.toString()))
  })
  const { wire } = open({ url })
  // Before start: it waits for the connection.
  const early = wire.send(Buffer.from('0'))
  await wire.start()
  await early
  await until(() => received.length === 1)
  current!.terminate()
  await until(() => current!.readyState === 3)
  await quiet(5)
  await Promise.all([1, 2, 3, 4].map((n) => wire.send(Buffer.from(String(n)))))
  await until(() => received.length === 5)
  expect(received).toEqual(['0', '1', '2', '3', '4'])
})

test('what the old connection delivered is read before the call back, and nothing of the new one is', async () => {
  const id = new Uint8Array(16)
  const { url } = await socketServer((ws, _headers, n) => {
    for (let i = 0; i < 3; i++) ws.send(Uint8Array.from([...id, n, i]))
    if (n === 1) ws.close(4001)
  })
  const internals = clockFor()
  const events: string[] = []
  const release = Promise.withResolvers<void>()
  const wire = MultiplexedWire.withInternals({ url }, async () => {
    events.push('reconnected')
    await release.promise
    events.push('torn down')
  }, internals)
  onTestFinished(() => wire.close())
  await wire.start()
  const reading = (async () => {
    for (let i = 0; i < 6; i++) events.push((await wire.recv())[1].join())
  })()
  // A sender that waits must not connect ahead of the reader.
  await until(() => events.length === 4)
  await wire.send(id, new Uint8Array(1))
  await quiet()
  expect(events).toEqual(['1,0', '1,1', '1,2', 'reconnected'])
  release.resolve()
  await reading
  expect(events.slice(4)).toEqual(['torn down', '2,0', '2,1', '2,2'])
})

test('a call back that fails is logged, and the connection goes on', async () => {
  const { url } = await socketServer((ws, _headers, n) => (n === 1 ? ws.close(4001) : ws.send(Buffer.from('ok'))))
  const { wire, lines } = open({ url }, () => { throw new Error('mine') })
  await wire.start()
  expect(text(await wire.recv())).toBe('ok')
  expect(lines.find((line) => line.level === 'ERROR')).toMatchObject({ error: new Error('mine') })
})

// ─── Closing ────────────────────────────────────────────────────────────────

test('close ends whoever waits, and no connection comes after it', async () => {
  const codes: number[] = []
  const { url, count } = await socketServer((ws) => ws.on('close', (code) => codes.push(code)))
  const { wire, clock } = open({ url })
  await wire.start()
  const waiting = watch(wire.recv())
  await Promise.all([wire.close(), wire.close(4005)])
  await until(() => waiting.state !== 'pending' && codes.length > 0)
  expect(waiting.error).toBeInstanceOf(WireClosed)
  await expect(wire.recv()).rejects.toThrow(WireClosed)
  await expect(wire.send(new Uint8Array(1))).rejects.toThrow(WireClosed)
  await expect(wire.start()).rejects.toThrow(WireClosed)
  await quiet()
  expect([codes, count(), clock.nextDue()]).toEqual([[1000], 1, null])
})

test('close while it connects gives up the attempt', async () => {
  const server = createServer()
  let peer: { destroyed: boolean } | null = null
  server.on('upgrade', (_request, socket) => {
    socket.on('error', () => {})
    socket.on('end', () => socket.destroy())
    peer = socket
  })
  const { port } = await httpServer(server)
  const { wire, clock } = open({ url: `ws://127.0.0.1:${port}` })
  const start = watch(wire.start())
  await until(() => peer !== null)
  await wire.close()
  await until(() => start.state !== 'pending')
  expect(start.error).toBeInstanceOf(WireClosed)
  await until(() => peer!.destroyed)
  expect(clock.nextDue()).toBeNull()
})

test('a peer is closed politely although much of what it sent is unread', async () => {
  const { url } = await socketServer((ws) => {
    for (let i = 0; i < 50; i++) ws.send(Buffer.alloc(100_000))
  })
  const { wire, clock } = open({ url })
  await wire.start()
  await quiet(200)
  await wire.close() // no time passes, so the 10 s after which it is dropped are not what ends it
  expect(clock.now()).toBe(0)
})

test('a recv that waits ends at close, also when the peer never answers it', async () => {
  const { url } = await silentServer()
  const { wire } = open({ url })
  await wire.start()
  const waiting = watch(wire.recv())
  await quiet(3)
  void wire.close()
  await until(() => waiting.state !== 'pending')
  expect(waiting.error).toBeInstanceOf(WireClosed)
})

test('a send goes on when the recv that acted on the drop has failed', async () => {
  const received: string[] = []
  const peers: WebSocket[] = []
  const { url } = await socketServer((ws) => {
    peers.push(ws)
    ws.on('message', (data: Buffer) => received.push(data.toString()))
  })
  let asked = 0
  let sent: ReturnType<typeof watch> | undefined
  const headersProvider = () => {
    if (++asked !== 2) return {}
    // While that recv connects, a sender begins to wait for it.
    sent = watch(wire.send(Buffer.from('still')))
    throw new Error('no token now')
  }
  const { wire } = open({ url, headersProvider })
  await wire.start()
  const receiving = watch(wire.recv())
  await until(() => peers.length === 1)
  peers[0]!.terminate()
  await until(() => receiving.state === 'rejected')
  await until(() => received.length > 0)
  expect([sent!.state, received]).toEqual(['resolved', ['still']])
})

test('offer sends only what the socket has room for, behind what was sent before', async () => {
  const received: string[] = []
  const peers: WebSocket[] = []
  const { url } = await socketServer((ws) => {
    peers.push(ws)
    ws.on('message', (data: Buffer) => received.push(data.subarray(16, 18).toString()))
  })
  const { clock, random } = clockFor()
  const wire = MultiplexedWire.withInternals({ url }, null, { clock, random })
  onTestFinished(() => wire.close())
  const id = Buffer.alloc(16, 1)
  const part = (name: string) => Buffer.from(name.padEnd(20_000))
  expect(wire.offer(id, part('no'))).toBe(false) // not connected
  await wire.start()
  void wire.send(id, part('s0'))
  // Within one step nothing has left, so the third is one too many.
  expect(['o1', 'o2', 'o3'].map((name) => wire.offer(id, part(name)))).toEqual([true, true, false])
  await until(() => received.length === 3)
  for (const name of ['o4', 'o5', 'o6']) {
    expect(wire.offer(id, part(name))).toBe(true)
    await until(() => received.at(-1) === name)
  }
  expect(received).toEqual(['s0', 'o1', 'o2', 'o4', 'o5', 'o6'])
  peers[0]!.terminate()
  await quiet()
  expect(wire.offer(id, part('no'))).toBe(false)
})
