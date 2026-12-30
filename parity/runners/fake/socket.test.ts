import { expect, test } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'
import type { SessionSocket } from '../scripted/sdk.ts'
import { FakeSocket } from './socket.ts'

const round = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
const bytes = (...values: number[]): Uint8Array => Uint8Array.of(...values)

test('both the fake and the real socket fit what the session uses', () => {
  const fits = (socket: SessionSocket): SessionSocket => socket
  const real = (socket: WebSocket): SessionSocket => fits(socket) // checked by the compiler
  expect(fits(new FakeSocket()).readyState).toBe(WebSocket.OPEN)
  expect(real).toBeTypeOf('function')
})

test('a message goes to its listener as a Buffer in a later round; with no listener it is lost', async () => {
  const socket = new FakeSocket()
  socket.receive(bytes(1))
  await round()
  expect(socket.lost).toBe(1)
  const got: unknown[] = []
  socket.on('message', (data, isBinary) => got.push([Buffer.isBuffer(data), [...data], isBinary]))
  socket.receive(bytes(2))
  expect(got).toEqual([])
  await round()
  expect(got).toEqual([[true, [2], true]])
})

test('a paused socket keeps its messages, in order', async () => {
  const socket = new FakeSocket()
  const got: number[] = []
  socket.on('message', (data) => got.push(data[0]))
  socket.pause()
  socket.receive(bytes(1))
  socket.receive(bytes(2))
  await round()
  expect(got).toEqual([])
  socket.resume()
  await round()
  expect(got).toEqual([1, 2])
})

test('held writes: one frame leaves, then bufferedAmount says stop', async () => {
  const socket = new FakeSocket()
  socket.hold(true)
  expect(socket.bufferedAmount).toBe(0)
  let done = 0
  socket.send(bytes(1), {}, () => done++)
  expect(socket.bufferedAmount).toBeGreaterThan(64 * 1024)
  await round()
  expect([socket.take(), done]).toEqual([[], 0])
  socket.hold(false)
  await round()
  expect([socket.take(), done, socket.bufferedAmount]).toEqual([[bytes(1)], 1, 0])
})

test('sending copies the bytes; text is refused', () => {
  const socket = new FakeSocket()
  const data = bytes(1)
  socket.send(data)
  data[0] = 9
  expect(socket.take()).toEqual([bytes(1)])
  expect(() => socket.send('text' as never)).toThrow(TypeError)
})

test('close comes later and once; stuck and late sends fail through their callback', async () => {
  const socket = new FakeSocket()
  const events: unknown[] = []
  socket.on('close', (code) => events.push(code))
  socket.hold(true)
  socket.send(bytes(1), {}, (e) => events.push(e?.message))
  socket.close(1000)
  socket.close(1001)
  socket.send(bytes(2), {}, (e) => events.push(e?.message))
  expect(events).toEqual([])
  await round()
  expect(events).toEqual(['the socket closed', 1000, 'WebSocket is not open'])
  expect([socket.closedBySdk, socket.take()]).toEqual([1000, []])
})

test('the real ws does the same where the fake copies it', async () => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise((resolve) => server.once('listening', resolve))
  const client = new WebSocket(`ws://127.0.0.1:${(server.address() as { port: number }).port}`)
  const peer = await new Promise<WebSocket>((resolve) => server.once('connection', (socket) => resolve(socket)))
  const got = new Promise((resolve) => peer.once('message', (data, isBinary) => resolve([Buffer.isBuffer(data), isBinary])))
  if (client.readyState !== WebSocket.OPEN) await new Promise((resolve) => client.once('open', resolve))
  let returned = false
  const sent = new Promise((resolve) => client.send(bytes(1), { binary: true }, () => resolve(returned)))
  returned = true
  expect(await sent).toBe(true)
  expect(await got).toEqual([true, true])
  client.close()
  await new Promise((resolve) => client.once('close', resolve))
  expect(await new Promise((resolve) => client.send(bytes(1), (e) => resolve(e instanceof Error)))).toBe(true)
  await new Promise((resolve) => server.close(resolve))
})
