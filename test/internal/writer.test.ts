/** From the queue to the socket: one rule for `ws` and for a `Channel`. */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import type { Connection } from '../../src/internal/connection.ts'
import { SessionRunner } from '../../src/internal/runner.ts'
import { SocketWriter } from '../../src/internal/writer.ts'
import { errorText } from '../../src/internal/logger.ts'
import { WireSerializer } from '../../src/wire/serializer.ts'
import { RTVIFrame, SpeechChunkFrame, SpeechEndFrame, SpeechStartFrame, type Frame } from '../../src/wire/frames.ts'
import { CONTEXT, rest } from '../support/adapter.ts'
import { captureLogs } from '../support/session.ts'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => void (logs = captureLogs()))
afterEach(() => logs.stop())

/** A peer that takes a frame only when told to. */
class Peer implements Pick<Connection, 'send' | 'bufferedAmount'> {
  got: string[] = []
  waiting: PromiseWithResolvers<void>[] = []
  foreignBytes = 0
  #bytes = 0
  #channel: boolean
  constructor(kind: 'ws' | 'channel') {
    this.#channel = kind === 'channel'
  }
  get bufferedAmount(): number {
    if (this.#channel) return this.waiting.length > 0 ? Infinity : 0
    return this.#bytes + this.foreignBytes
  }
  send(payload: Uint8Array): Promise<void> {
    this.got.push(new TextDecoder().decode(payload.subarray(0, 8)).trimEnd())
    const sent = Promise.withResolvers<void>()
    this.waiting.push(sent)
    this.#bytes += payload.length
    return sent.promise.then(() => void (this.#bytes -= payload.length))
  }
  async take(n = 1): Promise<void> {
    for (const { resolve } of this.waiting.splice(0, n)) resolve()
    await rest()
  }
}

const label = (f: Frame): string => ('text' in f ? f.text : f.frame === 'SpeechStartFrame' ? 'start' : 'end')

function open(kind: 'ws' | 'channel', size = 1, bulkMax = 256, real?: WireSerializer) {
  const peer = new Peer(kind)
  const clock = new FakeClock()
  const serializer = real ?? {
    serialize(frame: Frame): Uint8Array {
      if (label(frame) === 'bad') throw new Error('cannot be encoded')
      return new TextEncoder().encode(label(frame).padEnd(size))
    },
  }
  const runner: SessionRunner = new SessionRunner({
    factory: () => ({ handleFrame: async () => {}, settleResponse() {}, close: async () => {} }),
    host: { signalReady: () => writer.ready(), closeSession() {} },
    context: CONTEXT,
    clock,
    bulkMax,
  })
  const writer = new SocketWriter({ connection: peer, runner, serializer, clock })
  const say = (text: string, speechId = 1n) => runner.send(new SpeechChunkFrame({ speechId, text }))
  return { peer, runner, writer, clock, say }
}

test('a frame leaves in the same step in which it is sent', () => {
  const { peer, say } = open('ws')
  for (const text of ['a', 'b', 'c']) say(text)
  expect(peer.got).toEqual(['a', 'b', 'c'])
})

test('a socket gets at most 64 KiB, and more when it has room', async () => {
  const { peer, runner, say } = open('ws', 16_384)
  for (let i = 0; i < 9; i++) say(`f${i}`)
  expect(peer.got).toEqual(['f0', 'f1', 'f2', 'f3'])
  await peer.take()
  expect(peer.got).toHaveLength(5)
  while (peer.waiting.length > 0) await peer.take()
  expect(peer.got).toEqual(['f0', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8'])
  expect(runner.outEmpty).toBe(true)
})

test('with 65,535 bytes in the socket one more frame goes in, and with 65,536 it waits', () => {
  for (const [bytes, got] of [[65_535, ['a']], [65_536, []]] as const) {
    const { peer, say } = open('ws')
    peer.foreignBytes = bytes
    say('a')
    say('b')
    expect(peer.got).toEqual(got)
  }
})

test('a Channel gets one frame at a time', async () => {
  const { peer, say } = open('channel')
  for (const text of ['a', 'b', 'c']) say(text)
  expect(peer.got).toEqual(['a'])
  await peer.take()
  expect(peer.got).toEqual(['a', 'b'])
})

test('with a Channel whose first send hangs, an interruption still takes back everything behind it', async () => {
  const { peer, runner, say } = open('channel')
  runner.send(new SpeechStartFrame({ speechId: 1n }))
  for (const text of ['a', 'b']) say(text)
  runner.send(new SpeechEndFrame({ speechId: 1n }))
  say('newer', 2n)
  expect(runner.removeChunks(new Set([1n])).map(label)).toEqual(['a', 'b'])
  for (let i = 0; i < 4; i++) await peer.take()
  expect(peer.got).toEqual(['start', 'end', 'newer'])
})

test('a socket that leads back here while it sends keeps the order', () => {
  const { peer, say } = open('ws')
  const send = peer.send.bind(peer)
  peer.send = (payload) => {
    const sent = send(payload)
    if (peer.got.length === 1) say('inside')
    return sent
  }
  say('a')
  say('b')
  expect(peer.got).toEqual(['a', 'inside', 'b'])
})

test('a send that throws is one that failed', async () => {
  const { peer, writer, say } = open('ws')
  peer.send = () => { throw new Error('closed') }
  say('a')
  await writer.flush(1000)
  expect(logs.lines).toEqual([])
})

test('after stop nothing is written, and no timer is left', () => {
  const { peer, writer, clock, say } = open('ws')
  peer.foreignBytes = 65_536
  say('a')
  writer.stop()
  peer.foreignBytes = 0
  writer.ready()
  expect([peer.got, clock.nextDue()]).toEqual([[], null])
})

test('a frame that cannot be encoded is logged and skipped', () => {
  const { peer, say } = open('ws')
  for (const text of ['a', 'bad', 'b']) say(text)
  expect(peer.got).toEqual(['a', 'b'])
  expect(logs.lines.map((l) => l.message)).toEqual(['session: serialize failed for SpeechChunkFrame'])
})

test('a frame that the wire cannot carry is skipped, and the log says why without what was in it', () => {
  const { peer, runner, say } = open('ws', 1, 256, new WireSerializer())
  const circular: Record<string, unknown> = { phone: 'SECRET' }
  circular['self'] = circular
  say('SECRET \ud83d')
  runner.send(new RTVIFrame({ type: 'server-message', data: circular }))
  runner.send(new RTVIFrame({ type: 'server-message', data: { SECRET: 1n } }))
  expect(peer.got).toEqual([])
  say('fine')
  expect(peer.got).toHaveLength(1)
  expect(logs.lines).toHaveLength(3)
  for (const { level, message, error } of logs.lines) {
    if (level !== 'DEBUG') expect(`${message} ${errorText(error)}`).not.toContain('SECRET')
  }
})

test('a send that fails is the end: nothing more is written', async () => {
  const { peer, writer, say } = open('channel')
  say('a')
  say('b')
  peer.waiting.splice(0)[0]!.reject(new Error('gone'))
  await writer.flush(1000)
  await rest()
  say('c')
  expect(peer.got).toEqual(['a'])
})

test('a socket full of bytes that are not ours is looked at again', () => {
  const { peer, clock, say } = open('ws')
  peer.foreignBytes = 65_536
  say('a')
  expect(peer.got).toEqual([])
  peer.foreignBytes = 0
  clock.moveTo(clock.nextDue()!)
  clock.fireNext()
  expect(peer.got).toEqual(['a'])
  expect(clock.nextDue()).toBeNull()
})

describe('flush', () => {
  const settled = async (work: Promise<void>): Promise<boolean> => {
    let done = false
    void work.then(() => (done = true))
    await rest()
    return done
  }

  test('waits until the last frame has left', async () => {
    const { peer, writer, clock, say } = open('channel')
    expect(await settled(writer.flush(1000))).toBe(true)
    say('a')
    say('b')
    const flushed = writer.flush(1000)
    await peer.take()
    expect(await settled(flushed)).toBe(false)
    await peer.take()
    expect(await settled(flushed)).toBe(true)
    expect(clock.nextDue()).toBeNull()
  })

  test('but not longer than it may, nor after stop', async () => {
    const { writer, clock, say } = open('channel')
    say('a')
    const flushed = writer.flush(1000)
    clock.moveTo(1000)
    clock.fireNext()
    expect(await settled(flushed)).toBe(true)
    const again = writer.flush(1000)
    writer.stop()
    expect(await settled(again)).toBe(true)
  })
})
