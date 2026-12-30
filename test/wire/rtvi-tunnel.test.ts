/** Ports wire/test_rtvi_tunnel.py: an app message reaches the brain over a real socket, and cannot make it speak. */
import { afterEach, expect, test } from 'vitest'
import { WebSocket } from 'ws'
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, runSession, type RTVIMessage, type Session, type UserMessage } from '../../src/index.ts'
import { setLogSink } from '../../src/internal/logger.ts'
import {
  MalformedFrameError, RTVIFrame, RTVIType, SessionStartFrame, UserMessageFrame, WireSerializer, type Frame,
} from '../../src/wire/index.ts'
import { socketServer, until } from '../support/net.ts'

const lines: string[] = []
const listen = (): void => {
  lines.length = 0
  setLogSink(({ level, message }) => lines.push(`${level} ${message}`))
}
afterEach(() => setLogSink(null))

test('an unknown envelope body is skipped and not raised', () => {
  // Only field 99: a body this version has never heard of.
  const unknown = Uint8Array.of(0x9a, 0x06, 0x00)
  listen()
  expect(new WireSerializer().deserializeMessage(unknown)).toBeNull()
  expect(lines).toEqual(['WARNING wire: envelope with no known body (newer peer?); skipping'])
  expect(() => new WireSerializer().deserialize(unknown)).toThrow(MalformedFrameError)
})

const data = { t: 'cart_opened', d: { screen: 'cart', items: [1, 2, 3] } }

/** Answers a user message with one word, so that the test knows when everything before it is done. */
class Recording extends Brain {
  readonly seen: [string, unknown][] = []
  override async *onUserMessage(_session: Session, _msg: UserMessage) {
    yield new SpeechStart()
    yield new SpeechChunk('done')
    yield new SpeechEnd()
  }
  override async onRtvi(_session: Session, msg: RTVIMessage): Promise<void> {
    this.seen.push([msg.type, msg.data])
  }
}

/** The one callback that cannot speak, written as one that does. */
class Speaking extends Recording {
  // @ts-expect-error a generator is not allowed here; without types nothing says so
  override async *onRtvi(_session: Session, msg: RTVIMessage) {
    this.seen.push([msg.type, msg.data])
    yield new SpeechStart()
    yield new SpeechChunk('noted')
    yield new SpeechEnd()
  }
}

/** Sends one app message to a brain, then a user message. Returns all frames up to the end of its answer. */
async function run(brain: Recording): Promise<Frame[]> {
  listen()
  const serializer = new WireSerializer()
  const { url } = await socketServer((ws) => void runSession(ws, { brain: () => brain, sessionId: 's', token: null, allowUnverified: true }))
  const socket = new WebSocket(url)
  const frames: Frame[] = []
  socket.on('message', (bytes: Buffer) => frames.push(serializer.deserialize(bytes)))
  await until(() => socket.readyState === WebSocket.OPEN)
  for (const frame of [
    new SessionStartFrame({ turnId: 1n, sessionId: 's' }),
    new RTVIFrame({ type: RTVIType.CLIENT_MESSAGE, data }),
    new UserMessageFrame({ turnId: 2n, text: 'hi' }),
  ]) socket.send(serializer.serialize(frame))
  await until(() => frames.some((frame) => frame.frame === 'SpeechEndFrame'))
  socket.close()
  return frames
}
const said = (frames: Frame[]): string[] => frames.flatMap((frame) => (frame.frame === 'SpeechChunkFrame' ? [frame.text] : []))

test('an app message reaches the brain as it was sent, and the call stays silent', async () => {
  const brain = new Recording()
  expect(said(await run(brain))).toEqual(['done'])
  expect(brain.seen).toEqual([['client-message', data]])
})

test('speaking from an app message puts nothing on the wire', async () => {
  const brain = new Speaking() as unknown as Recording
  expect(said(await run(brain))).toEqual(['done'])
  // The generator is never started, so nothing in it ran.
  expect(brain.seen).toEqual([])
  expect(lines).toContain("ERROR brain: onRtvi failed for 'client-message'")
})
