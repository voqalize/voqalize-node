/**
 * Python's `cortex/test_agent_endframe_teardown.py`: an EndFrame reaches the adapter, the session is
 * taken down, and its name is free again. Python looks at the agent's map; here a frame for a session
 * that has ended is dropped with a warning, and a new start makes a new adapter.
 */
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { WebSocket } from 'ws'
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type Session, type Speaking } from '../../src/index.ts'
import type { Emitter, SessionRunner } from '../../src/internal/runner.ts'
import { EndFrame, RTVIFrame, SessionStartFrame, SpeechChunkFrame, UserMessageFrame, type Frame } from '../../src/wire/frames.ts'
import { WireSerializer } from '../../src/wire/serializer.ts'
import { MultiplexedWire } from '../../src/wire/transport.ts'
import { openCall, startAgent, startCortex, TestAdapter } from '../support/agent.ts'
import { quiet, socketServer, until } from '../support/net.ts'
import { captureLogs } from '../support/session.ts'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => void (logs = captureLogs()))
afterEach(() => logs.stop())

test('endframe tears down session cleanly', async () => {
  const made: Recorder[] = []
  class Recorder extends TestAdapter {
    readonly seen: string[] = []
    closed = false
    constructor() {
      super()
      made.push(this)
    }
    async handleFrame(frame: Frame): Promise<void> {
      this.seen.push(frame.frame)
    }
    override async close(): Promise<void> {
      this.closed = true
    }
  }
  const cortex = await startCortex()
  startAgent(cortex, { factory: () => new Recorder() })
  const { voice } = await openCall(cortex, 's1')
  await voice.send(new UserMessageFrame({ turnId: 2n, text: 'hi' }))
  await voice.send(new EndFrame())
  await until(() => made[0]?.closed === true)
  expect(made[0]!.seen).toEqual(['SessionStartFrame', 'UserMessageFrame', 'EndFrame'])

  await voice.send(new UserMessageFrame({ turnId: 3n, text: 'too late' }))
  await until(() => logs.lines.some((line) => line.message.includes('dropping UserMessageFrame for unknown session')))
  await voice.send(new SessionStartFrame({ turnId: 1n, sessionId: 's1' }))
  await until(() => made.length === 2)
  expect(made[0]!.seen).toHaveLength(3)
})

// What goes out after an End is Python's: `CortexAgent` of 0.18.0 did the same in each of these cases.

test('what a session sends in its onSessionEnd still goes out', async () => {
  class Polite extends Brain {
    override async *onUserMessage(): Speaking {
      yield new SpeechStart()
      yield new SpeechChunk('x')
      yield new SpeechEnd()
    }
    override onSessionEnd(session: Session): void {
      for (let n = 0; n < 200; n++) session.sendRtvi('server-message', { n })
    }
  }
  const cortex = await startCortex()
  startAgent(cortex, { brain: () => new Polite() })
  const { voice } = await openCall(cortex, 's1')
  await voice.send(new EndFrame())
  const frames = await voice.collectUntil((f) => f.length === 200)
  expect(frames.map((f) => (f instanceof RTVIFrame ? f.data : null))).toEqual(Array.from({ length: 200 }, (_, n) => ({ n })))
})

/** Says `count` chunks when the user speaks, and 5 more when it closes. */
class Wordy extends TestAdapter {
  readonly #emitter: Emitter
  readonly #count: number
  readonly #size: number
  readonly #onClose: () => void
  constructor(emitter: Emitter, count: number, size: number, onClose: () => void = () => {}) {
    super()
    this.#emitter = emitter
    this.#count = count
    this.#size = size
    this.#onClose = onClose
  }
  #say(name: string): void {
    this.#emitter.send(new SpeechChunkFrame({ speechId: 1n, text: `${name}:${'x'.repeat(this.#size)}` }))
  }
  async handleFrame(frame: Frame): Promise<void> {
    if (frame instanceof UserMessageFrame) for (let i = 0; i < this.#count; i++) this.#say(`${i}`)
  }
  override async close(): Promise<void> {
    for (let i = 0; i < 5; i++) this.#say(`end${i}`)
    this.#onClose()
  }
}
const expectedNames = (count: number) => [...Array.from({ length: count }, (_, i) => `${i}`), 'end0', 'end1', 'end2', 'end3', 'end4']

test('what is queued before an End goes out while the connection takes it', async () => {
  const cortex = await startCortex()
  startAgent(cortex, { factory: (emitter) => new Wordy(emitter, 200, 10) })
  const { voice } = await openCall(cortex, 's1')
  await voice.send(new UserMessageFrame({ turnId: 2n, text: 'go' }))
  await voice.send(new EndFrame())
  const frames = await voice.collectUntil((f) => f.length === 205)
  expect(frames.map((f) => (f instanceof SpeechChunkFrame ? f.text.split(':')[0] : null))).toEqual(expectedNames(200))
})

test('what a full connection does not take by the end of the session is dropped, and others go on', async () => {
  const serializer = new WireSerializer()
  const got: string[] = []
  let peer!: WebSocket
  const { url } = await socketServer((ws) => {
    peer = ws
    ws.on('message', (data: Buffer) => {
      const frame = serializer.deserializeMessage(data.subarray(16))
      if (frame instanceof SpeechChunkFrame) got.push(`${data[0]}/${frame.text.split(':')[0]}`)
    })
  })
  const cortex = await startCortex()
  let closed = 0
  const runners: Emitter[] = []
  startAgent(cortex, { factory: (emitter) => (runners.push(emitter), new Wordy(emitter, 200, 200_000, () => closed++)) }, { cortexUrl: url })
  await until(() => peer !== undefined)
  const send = (id: number, ...frames: Frame[]) => {
    for (const frame of frames) peer.send(Buffer.concat([Buffer.alloc(16, id), serializer.serialize(frame)]))
  }
  peer.pause()
  send(1, new SessionStartFrame({ turnId: 1n, sessionId: 'a' }), new UserMessageFrame({ turnId: 2n, text: 'go' }))
  await quiet(200) // the buffers of the system fill up
  send(1, new EndFrame())
  await until(() => closed === 1)
  await quiet()
  expect((runners[0] as SessionRunner).outEmpty, 'the unsent text is let go').toBe(true)
  peer.resume()
  for (let seen = -1; seen !== got.length; await quiet(200)) seen = got.length
  // The connection moves again, and a second session gets everything through, large as it is.
  send(2, new SessionStartFrame({ turnId: 1n, sessionId: 'b' }), new EndFrame())
  await until(() => got.includes('2/end4'))
  const first = got.filter((name) => name.startsWith('1/'))
  expect(first.length).toBeLessThan(200)
  expect(first.length).toBeGreaterThan(0)
  expect(first).toEqual(expectedNames(200).slice(0, first.length).map((name) => `1/${name}`))
})

test('a connection that stands still is given what it has room for, and the rest does not wait', async () => {
  const cortex = await startCortex()
  let closed = 0
  startAgent(cortex, { factory: (emitter) => new Wordy(emitter, 3, 10, () => closed++) })
  const { voice } = await openCall(cortex, 's1')
  // The writer's own send never ends, as over a socket that takes nothing; this one still has room.
  vi.spyOn(MultiplexedWire.prototype, 'send').mockReturnValueOnce(new Promise(() => {}))
  onTestFinished(() => void vi.restoreAllMocks())
  await voice.send(new UserMessageFrame({ turnId: 2n, text: 'go' }))
  await voice.send(new EndFrame())
  await until(() => closed === 1)
  const frames = await voice.collectUntil((f) => f.length === 7)
  expect(frames.map((f) => (f instanceof SpeechChunkFrame ? f.text.split(':')[0] : null))).toEqual(expectedNames(3).slice(1))
})
