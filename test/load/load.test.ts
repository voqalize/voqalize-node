/** The load check sees what it is there to see. It runs by itself, with `npm run test:load`. */
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { expect, onTestFinished, test } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'
import {
  ErrorCode, ErrorFrame, InterruptionFrame, RTVIFrame, SpeechChunkFrame, SpeechEndFrame, SpeechStartFrame, WireSerializer, type Frame,
} from '../../src/wire/index.ts'
import { CHUNKS, problemsOf, type Said } from './crossed.ts'
import { record, silences } from './tape.ts'

const TURNS = new Map<bigint, Said>([[2n, { text: 't0', cut: false }], [3n, { text: 't1', cut: true }]])
const unit = (id: bigint, turnId: bigint, text: string, chunks: number): Frame[] => [
  new SpeechStartFrame({ speechId: id, turnId }),
  ...Array.from({ length: chunks }, () => new SpeechChunkFrame({ speechId: id, text })),
  new SpeechEndFrame({ speechId: id }),
]
const message = (caller: string, said: string, turnId: bigint | null): Frame => new RTVIFrame({ type: 'server-message', data: { caller, said }, turnId })
const good = (): Frame[] => [
  ...unit(1n, 1n, 'a greeting ', 1), ...unit(2n, 2n, 'a t0 ', CHUNKS), message('a', 't0', 2n), ...unit(3n, 3n, 'a t1 ', 2),
]

test('a call that got its own words has no problem', () => expect(problemsOf('a', TURNS, good())).toEqual([]))

test.each<[string, (frames: Frame[]) => Frame[], string]>([
  ['words of another call', (f) => f.with(5, new SpeechChunkFrame({ speechId: 2n, text: 'b t0 ' })), 'heard "b t0 "'],
  ['words of another call in a turn that was cut', (f) => f.with(-2, new SpeechChunkFrame({ speechId: 3n, text: 'b t1 ' })), 'heard "b t1 "'],
  ['words of another turn', (f) => f.with(-2, new SpeechChunkFrame({ speechId: 3n, text: 'a t0 ' })), 'heard "a t0 " in turn 3'],
  ['a chunk missing', (f) => f.toSpliced(5, 1), 'turn 2 said'],
  ['another greeting', (f) => f.toSpliced(1, 1), 'the greeting was'],
  ['speech for a turn it never had', (f) => [...f, new SpeechStartFrame({ speechId: 9n, turnId: 9n })], 'turn 9, which it never had'],
  ['a message of another call', (f) => [...f, message('b', 't0', 2n)], 'a message of b'],
  ['a message for another turn', (f) => [...f, message('a', 't0', 3n)], 'came for turn 3'],
  ['a message for no turn', (f) => [...f, message('a', 't0', null)], 'came for turn null'],
  ['an error', (f) => [...f, new ErrorFrame({ code: ErrorCode.OVERLOAD, message: 'full', fatal: false })], 'a: full'],
])('%s is a problem', (_, spoil, want) => {
  expect(problemsOf('a', TURNS, spoil(good())).join('\n')).toContain(want)
})

test('the tape says how long a cut turn went on talking', async () => {
  const { emit, send } = WebSocket.prototype
  onTestFinished(() => void Object.assign(WebSocket.prototype, { emit, send }))
  record()
  const codec = new WireSerializer()
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  onTestFinished(() => void server.close())
  await once(server, 'listening')
  const client = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`)
  const [peer] = (await once(server, 'connection')) as [WebSocket]
  if (client.readyState !== WebSocket.OPEN) await once(client, 'open')
  onTestFinished(() => client.terminate())
  silences() // both ends are of this process: only what the brain's end does from here counts

  const [start, chunk] = unit(1n, 2n, 'x', 1).map((frame) => codec.serialize(frame)) as [Uint8Array, Uint8Array]
  peer.send(start)
  const began = performance.now()
  peer.emit('message', Buffer.from(codec.serialize(new InterruptionFrame({ throughTurn: 2n }))), true)
  while (performance.now() - began < 20); // the late word of a turn that does not stop
  peer.send(chunk)
  const found = silences()
  expect(found.late).toBe(0)
  expect(found.ms).toHaveLength(1)
  expect(found.ms[0]).toBeGreaterThanOrEqual(19)
})
