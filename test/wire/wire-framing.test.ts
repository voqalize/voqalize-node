/** One binary WebSocket message carries one envelope, as it is. Ports `wire/test_wire_framing.py`. */
import { expect, onTestFinished, test } from 'vitest'
import { MultiplexedWire, Wire } from '../../src/wire/index.ts'
import { socketServer, until } from '../support/net.ts'

const bytes = (...values: number[]) => Uint8Array.from(values)

async function wireTo(messages: (string | Uint8Array)[], received: unknown[] = []) {
  const { url } = await socketServer((ws) => {
    ws.on('message', (data, isBinary) => received.push(isBinary ? new Uint8Array(data as Buffer) : 'text'))
    for (const message of messages) ws.send(message)
    if (messages.length > 0) ws.close()
  })
  const wire = new Wire({ url })
  onTestFinished(() => wire.close())
  await wire.start()
  return wire
}

test('send writes the payload and nothing else', async () => {
  const received: unknown[] = []
  const wire = await wireTo([], received)
  await wire.send(Buffer.from('abc'))
  await wire.send(bytes(0, 1, 2))
  await until(() => received.length === 2)
  expect(received).toEqual([new Uint8Array(Buffer.from('abc')), bytes(0, 1, 2)])
})

test('recv returns the payload verbatim', async () => {
  const wire = await wireTo([Buffer.from('hello'), bytes(0xff, 0xfe)])
  expect(Buffer.from(await wire.recv()).toString()).toBe('hello')
  expect(await wire.recv()).toEqual(bytes(0xff, 0xfe))
})

test('a text message is an error', async () => {
  const wire = await wireTo(['hello'])
  await expect(wire.recv()).rejects.toThrow(/TEXT/)
})

test('an empty message is an error', async () => {
  const wire = await wireTo([bytes()])
  await expect(wire.recv()).rejects.toThrow('wire received empty websocket message')
})

test('on a shared connection 16 bytes name the session', async () => {
  const received: Uint8Array[] = []
  const id = Uint8Array.from({ length: 16 }, (_, i) => i)
  const { url } = await socketServer((ws) => {
    ws.on('message', (data: Buffer) => received.push(new Uint8Array(data)))
    ws.send(Uint8Array.from([...id, 7, 8]))
    ws.send(id)
    ws.send(id.subarray(1))
  })
  const wire = new MultiplexedWire({ url })
  onTestFinished(() => wire.close())
  await wire.start()
  await expect(wire.recv()).resolves.toEqual([id, bytes(7, 8)])
  await expect(wire.recv()).resolves.toEqual([id, bytes()])
  await expect(wire.recv()).rejects.toThrow('multiplexed wire received short message (15 bytes); need at least 16')

  await wire.send(id, bytes(1))
  await expect(wire.send(bytes(1, 2), bytes(1))).rejects.toThrow('session_id must be exactly 16 bytes, got 2')
  await until(() => received.length === 1)
  expect(received).toEqual([Uint8Array.from([...id, 1])])
})
