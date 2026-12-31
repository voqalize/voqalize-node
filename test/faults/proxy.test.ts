/** The fault proxy does the faults it promises, against a plain `ws` server. */
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { WebSocket as Client, WebSocketServer, type WebSocket } from 'ws'
import { FaultProxy } from '../support/fault-proxy.ts'

let server: WebSocketServer
let proxy: FaultProxy
let client: Client
let peer: WebSocket

beforeEach(async () => {
  server = new WebSocketServer({ port: 0, host: '127.0.0.1', perMessageDeflate: false })
  await once(server, 'listening')
  proxy = await FaultProxy.start((server.address() as AddressInfo).port)
  client = new Client(`ws://127.0.0.1:${proxy.port}/`, { perMessageDeflate: false })
  const accepted = once(server, 'connection')
  await once(client, 'open')
  ;[peer] = (await accepted) as [WebSocket]
  for (const socket of [client, peer]) socket.on('error', () => {})
})
afterEach(async () => {
  client.terminate()
  await proxy[Symbol.asyncDispose]()
  for (const socket of server.clients) socket.terminate()
  await new Promise((resolve) => server.close(resolve))
})

/** The next messages, as text. */
function messages(socket: WebSocket, count: number): Promise<string[]> {
  const got: string[] = []
  return new Promise((resolve) => {
    socket.on('message', (data: Buffer) => {
      if (got.push(data.toString()) === count) resolve(got)
    })
  })
}

test.each([1, 7])('bytes in pieces of %i arrive whole and in order', async (bytes) => {
  proxy.split(bytes)
  const last = messages(peer, 3)
  for (const text of ['one', 'x'.repeat(200), 'three']) client.send(text)
  expect(await last).toEqual(['one', 'x'.repeat(200), 'three'])
  const back = messages(client, 1)
  peer.send('back')
  expect(await back).toEqual(['back'])
})

test('a delay holds everything back, in order', async () => {
  proxy.delay(30)
  const both = messages(peer, 2)
  const started = performance.now()
  client.send('a')
  client.send('b')
  expect(await both).toEqual(['a', 'b'])
  expect(performance.now() - started).toBeGreaterThanOrEqual(28)
})

test('a cut is a close without a handshake on both sides', async () => {
  const both = Promise.all([once(client, 'close'), once(peer, 'close')])
  proxy.cut()
  expect((await both).map(([code]) => code as number)).toEqual([1006, 1006])
})

test('a clean close goes through', async () => {
  const both = Promise.all([once(client, 'close'), once(peer, 'close')])
  client.close(1000)
  expect((await both).map(([code]) => code as number)).toEqual([1000, 1000])
})

test('half-open: the server goes on sending and hears nothing', async () => {
  const gone = once(client, 'close')
  proxy.leaveHalfOpen()
  await gone
  await new Promise<void>((resolve, reject) => {
    peer.send('anyone?', (error) => (error ? reject(error) : resolve()))
  })
  expect(peer.readyState).toBe(Client.OPEN)
})

test('who does not read lets the bytes pile up at the sender, and gets them all when it reads again', async () => {
  proxy.stopReading()
  const piece = Buffer.alloc(1 << 20)
  let count = 0
  // The buffers of the network take some megabytes.
  while (peer.bufferedAmount < 4 * piece.length && count < 200) {
    peer.send(piece)
    count++
    await new Promise((resolve) => setImmediate(resolve))
  }
  expect(peer.bufferedAmount).toBeGreaterThanOrEqual(4 * piece.length)
  let bytes = 0
  const all = new Promise<void>((resolve) => {
    client.on('message', (data: Buffer) => {
      if ((bytes += data.length) === count * piece.length) resolve()
    })
  })
  proxy.readAgain()
  await all
})
