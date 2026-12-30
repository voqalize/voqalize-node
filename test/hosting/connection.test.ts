/** The two kinds of socket behind one interface: what they deliver, and that nothing is lost, left or thrown. */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { EventEmitter } from 'node:events'
import { expect, onTestFinished, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { FakeSocket } from '../../parity/runners/fake/socket.ts'
import type { Channel, SessionSocket } from '../../src/hosting/channel.ts'
import { connect } from '../../src/hosting/connection.ts'
import { captureLogs } from '../support/session.ts'
import { Endpoint, quiet, round, socketServer, until, watch } from '../support/net.ts'

const one = Uint8Array.of(1)

function logs() {
  const { lines, stop } = captureLogs()
  onTestFinished(stop)
  return lines
}

function opened(socket: Channel | SessionSocket) {
  const connection = connect(socket)
  const seen: unknown[] = []
  connection.open({ message: (payload) => seen.push(payload), closed: () => seen.push('closed') })
  return { connection, seen }
}

const listeners = (socket: EventEmitter) => socket.eventNames().map((name) => [name, socket.listenerCount(name)])

/** Both ends of a real connection: ours, as a server has it, and the peer's. */
async function realPair() {
  const { promise, resolve } = Promise.withResolvers<WebSocket>()
  const { url } = await socketServer((ws) => {
    ws.removeAllListeners('error') // the connection has to bring its own
    resolve(ws)
  })
  const peer = new WebSocket(url)
  peer.on('error', () => {})
  const socket = await promise
  await until(() => peer.readyState === WebSocket.OPEN)
  return { socket, peer }
}

test('a socket delivers bytes, null for text, and closed once', async () => {
  const { socket, peer } = await realPair()
  const before = listeners(socket)
  const { connection, seen } = opened(socket)
  peer.send(one)
  peer.send('text')
  peer.send(new Uint8Array())
  await connection.send(Uint8Array.of(9))
  peer.close(1000)
  await until(() => seen.includes('closed'))
  await quiet()
  expect(seen).toEqual([one, null, new Uint8Array(), 'closed'])
  expect(Object.getPrototypeOf(seen[0])).toBe(Uint8Array.prototype)
  expect(listeners(socket)).toEqual(before)
})

test('a send settles in every case', async () => {
  const socket = new FakeSocket()
  const { connection } = opened(socket)
  socket.hold(true)
  const stuck = watch(connection.send(one))
  await quiet(5)
  expect([stuck.state, connection.bufferedAmount > 64 * 1024]).toEqual(['pending', true])
  // A socket that forgets its callbacks when it closes must not leave the writer waiting.
  vi.spyOn(socket, 'send').mockImplementation(() => {})
  const forgotten = watch(connection.send(one))
  socket.drop()
  await until(() => stuck.state !== 'pending' && forgotten.state !== 'pending')
  expect([stuck.state, forgotten.state]).toEqual(['rejected', 'rejected'])
  await expect(connection.send(one)).rejects.toThrow('the socket is closed')
})

test('a send that throws, and one that nobody waits for, only reject', async () => {
  const socket = new FakeSocket()
  const { connection } = opened(socket)
  vi.spyOn(socket, 'send').mockImplementation(() => { throw new Error('CONNECTING') })
  void connection.send(one)
  await expect(connection.send(one)).rejects.toThrow('CONNECTING')
  await quiet(3)
})

test('a socket that was closed already says so, after open has returned', async () => {
  const socket = new FakeSocket()
  socket.drop()
  await round()
  const { seen } = opened(socket)
  expect(seen).toEqual([])
  await round()
  expect(seen).toEqual(['closed'])
  expect(listeners(socket)).toEqual([])
})

test('a socket that closes between connect and open says so too', async () => {
  const socket = new FakeSocket()
  const connection = connect(socket)
  socket.drop()
  await round()
  const closed = vi.fn()
  connection.open({ message: () => {}, closed })
  await round()
  expect(closed).toHaveBeenCalledTimes(1)
})

test('an error of the socket never ends the process, before open and after release', async () => {
  const lines = logs()
  const socket = new FakeSocket()
  const connection = connect(socket)
  socket.emit('error', new Error('early'))
  connection.open({ message: () => {}, closed: () => {} })
  connection.release()
  expect(socket.listenerCount('message')).toBe(0)
  socket.emit('error', new Error('late'))
  expect(lines.map((line) => line.message)).toEqual(['early', 'late'].map((e) => `session: the socket failed: ${e}`))
  socket.drop()
  await round()
  expect(listeners(socket)).toEqual([])
})

test('nothing is delivered after release', async () => {
  const socket = new FakeSocket()
  const { connection, seen } = opened(socket)
  connection.release()
  socket.receive(one)
  socket.drop()
  await quiet(5)
  expect(seen).toEqual([])
})

test('events run in the context that opened the connection', async () => {
  const storage = new AsyncLocalStorage<string>()
  const socket = new FakeSocket()
  const seen: unknown[] = []
  const note = () => void seen.push(storage.getStore())
  storage.run('call', () => connect(socket).open({ message: note, closed: note }))
  socket.receive(one)
  await quiet(3)
  socket.drop()
  await quiet(3)
  expect(seen).toEqual(['call', 'call'])
})

// ─── Channel ────────────────────────────────────────────────────────────────

test('a channel is read until it rejects', async () => {
  const [mine, other] = Endpoint.pair()
  const { connection, seen } = opened(mine)
  await other.send(one)
  await other.send('text' as unknown as Uint8Array)
  await quiet(3)
  other.close()
  await quiet(3)
  expect(seen).toEqual([one, null, 'closed'])
  await expect(connection.send(one)).rejects.toThrow('the socket is closed')
})

test('a channel is given one message at a time, and its send settles when the channel closes', async () => {
  const reading = Promise.withResolvers<Uint8Array>()
  const sending = Promise.withResolvers<void>()
  const { connection } = opened({ send: () => sending.promise, recv: () => reading.promise })
  expect(connection.bufferedAmount).toBe(0)
  const sent = connection.send(one)
  expect(connection.bufferedAmount).toBe(Infinity)
  sending.resolve()
  await sent
  expect(connection.bufferedAmount).toBe(0)

  const hanging = opened({ send: () => new Promise<void>(() => {}), recv: () => reading.promise })
  const stuck = watch(hanging.connection.send(one))
  reading.reject(new Error('closed'))
  await quiet(3)
  expect([stuck.state, hanging.connection.bufferedAmount]).toEqual(['rejected', 0])
})

test('a channel whose send or recv throws, or whose send gives no promise, is no surprise', async () => {
  const reading = Promise.withResolvers<Uint8Array>()
  const { connection } = opened({
    send: (data: Uint8Array) => { if (data[0] === 1) throw new Error('mine') },
    recv: () => reading.promise,
  })
  await connection.send(Uint8Array.of(2))
  await expect(connection.send(one)).rejects.toThrow('mine')

  const { seen } = opened({ send: () => {}, recv: () => { throw new Error('no') } })
  expect(seen, 'closed was called inside open').toEqual([])
  await quiet(3)
  expect(seen).toEqual(['closed'])
})

test('a channel whose recv gives nothing at once, for ever, ends the call and not the event loop', async () => {
  const lines = logs()
  const { seen } = opened({ send: () => {}, recv: (async () => undefined) as unknown as Channel['recv'] })
  await round()
  expect(seen).toEqual(['closed'])
  expect(lines).toMatchObject([{ level: 'ERROR' }])
})

test('a released channel is not read again', async () => {
  let asked = 0
  const next = Promise.withResolvers<Uint8Array>()
  const { connection, seen } = opened({ send: () => {}, recv: () => (asked++, next.promise) })
  await quiet(1)
  connection.release()
  next.resolve(one)
  await quiet(3)
  expect([asked, seen]).toEqual([1, []])
})

test('anything else is refused in words', () => {
  expect(() => connect({ send: () => {} } as unknown as Channel)).toThrow(/WebSocket of the ws package, or a Channel/)
})
