/**
 * Python's `unit/test_engine.py`: one `SessionRunner` behind a fake host. Python looks at the depth of
 * the queues inside the runner; here `popOut` counts them, or a `Lanes` is tested by itself.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import { DEFAULT_BULK_MAX, DEFAULT_PRIORITY_MAX, Lanes } from '../../src/internal/lanes.ts'
import { SessionRunner, type Emitter, type SessionAdapter } from '../../src/internal/runner.ts'
import {
  CancelFrame, EndFrame, InterruptionFrame, ResponseFrame, SpeechChunkFrame, SpeechEndFrame, SpeechStartFrame,
  UserMessageFrame, type Frame,
} from '../../src/wire/frames.ts'
import { CONTEXT, names, ofKind, rest } from '../support/adapter.ts'
import { captureLogs } from '../support/session.ts'

class Recorder implements SessionAdapter {
  received: Frame[] = []
  closed = 0
  emitter: Emitter
  onFrame: (frame: Frame, adapter: Recorder) => void | Promise<void>
  onClose: () => void | Promise<void> = () => {}
  constructor(emitter: Emitter, onFrame: Recorder['onFrame']) {
    this.emitter = emitter
    this.onFrame = onFrame
  }
  async handleFrame(frame: Frame): Promise<void> {
    this.received.push(frame)
    await this.onFrame(frame, this)
  }
  settleResponse(frame: ResponseFrame): void {
    this.received.push(frame)
  }
  async close(): Promise<void> {
    this.closed++
    await this.onClose()
  }
}

function build(options: { bulkMax?: number; onFrame?: Recorder['onFrame'] } = {}) {
  let adapter!: Recorder
  const host = { ready: 0, closed: [] as SessionRunner[] }
  const runner = new SessionRunner({
    factory: (emitter) => (adapter = new Recorder(emitter, options.onFrame ?? (() => {}))),
    host: { signalReady: () => void host.ready++, closeSession: (r) => void host.closed.push(r) },
    context: CONTEXT,
    clock: new FakeClock(),
    bulkMax: options.bulkMax,
  })
  return { runner, adapter, host }
}

const chunk = (text: string, speechId = 1n) => new SpeechChunkFrame({ speechId, text })
const texts = (frames: Frame[]) => frames.flatMap((f) => ('text' in f ? [f.text] : []))
const drain = (runner: SessionRunner): Frame[] => {
  const out: Frame[] = []
  for (let f = runner.popOut(); f !== null; f = runner.popOut()) out.push(f)
  return out
}

let logs: ReturnType<typeof captureLogs>
beforeEach(() => void (logs = captureLogs()))
afterEach(() => logs.stop())

test('priority lane dispatched before bulk', async () => {
  const { runner, adapter } = build({ bulkMax: 64 })
  for (const text of ['a', 'b', 'c']) runner.enqueueInbound(new UserMessageFrame({ text }))
  runner.enqueueInbound(new InterruptionFrame({ throughTurn: 3n }))
  runner.start()
  await rest()
  expect(names(adapter.received)[0]).toBe('InterruptionFrame')
  expect(texts(adapter.received)).toEqual(['a', 'b', 'c'])
})

test('inbound bulk lane drops newest and signals error', async () => {
  const { runner, adapter } = build({ bulkMax: 4 })
  for (let i = 0; i < 8; i++) runner.enqueueInbound(chunk(`f${i}`))
  runner.start()
  await rest()
  expect(texts(ofKind(adapter.received, 'SpeechChunkFrame'))).toEqual(['f0', 'f1', 'f2', 'f3'])
  expect(ofKind(adapter.received, 'ErrorFrame')).toMatchObject([
    { fatal: false, code: 'overload', message: 'voqalize: inbound queue full; dropping data frames until consumer catches up' },
  ])
})

test('a full bulk lane still queues what it cannot shed', () => {
  const lanes = new Lanes({ priorityMax: 32, bulkMax: 2, label: 'inbound' })
  for (let i = 0; i < 4; i++) expect(lanes.put(chunk(`c${i}`))).toBe(i < 2)
  expect(lanes.depth).toBe(2)
  expect(lanes.put(new UserMessageFrame({ turnId: 9n, text: 'say this anyway' }))).toBe(true)
  expect(lanes.depth).toBe(3)
})

test('outbound overflow delivers error frame', async () => {
  const { runner, adapter, host } = build({
    bulkMax: 4,
    onFrame: (frame, a) => {
      if (frame.frame === 'UserMessageFrame') for (let i = 0; i < 64; i++) a.emitter.send(chunk(`c${i}`))
    },
  })
  runner.enqueueInbound(new UserMessageFrame({ text: 'go' }))
  runner.start()
  await rest()
  expect(ofKind(adapter.received, 'ErrorFrame')).toMatchObject([
    { fatal: false, message: 'voqalize: outbound queue full; dropping data frames until wire catches up' },
  ])
  expect(host.closed).toEqual([])
  expect(texts(drain(runner))).toEqual(['c0', 'c1', 'c2', 'c3'])
})

test('outbound priority frame pops first', () => {
  const { runner } = build({ bulkMax: 64 })
  for (let i = 0; i < 3; i++) runner.send(chunk(`n${i}`))
  runner.send(new CancelFrame())
  expect(names(drain(runner))).toEqual(['CancelFrame', 'SpeechChunkFrame', 'SpeechChunkFrame', 'SpeechChunkFrame'])
})

test('end drains behind queued data', async () => {
  const { runner, adapter, host } = build({ bulkMax: 64 })
  for (const f of [chunk('one'), chunk('two'), new EndFrame()]) runner.enqueueInbound(f)
  runner.start()
  await rest()
  expect(host.closed).toEqual([runner])
  expect(names(adapter.received)).toEqual(['SpeechChunkFrame', 'SpeechChunkFrame', 'EndFrame'])
})

test('endframe tears down and notifies host', async () => {
  const { runner, adapter, host } = build()
  runner.enqueueInbound(new EndFrame())
  runner.start()
  await rest()
  expect(host.closed).toEqual([runner])
  expect(adapter.closed).toBe(1)
  expect(adapter.received.at(-1)?.frame).toBe('EndFrame')
})

test('default maxsizes positive', () => {
  expect([DEFAULT_BULK_MAX, DEFAULT_PRIORITY_MAX]).toEqual([256, 32])
})

// ─── What Python's file leaves to other tests ─────────────────────────────────

describe('the queues', () => {
  test('one control frame more than 32 is a bug, and says so', () => {
    const lanes = new Lanes({ priorityMax: DEFAULT_PRIORITY_MAX, bulkMax: 2, label: 'inbound' })
    for (let i = 0; i < DEFAULT_PRIORITY_MAX; i++) lanes.put(new InterruptionFrame())
    expect(() => lanes.put(new InterruptionFrame())).toThrow('inbound priority lane overflow at 32')
  })

  test('taking chunks back leaves every other frame where it was', () => {
    const { runner } = build()
    const frames = [
      new SpeechStartFrame({ speechId: 1n }), chunk('old'), new SpeechEndFrame({ speechId: 1n }),
      new SpeechStartFrame({ speechId: 2n }), chunk('new', 2n), chunk('old too'), new EndFrame(),
    ]
    for (const f of frames) runner.send(f)
    expect(texts([...runner.removeChunks(new Set([1n]))])).toEqual(['old', 'old too'])
    expect(drain(runner)).toEqual(frames.filter((f) => !('text' in f && f.speechId === 1n)))
  })

  test('taking chunks back ends an episode of congestion, as popping does', async () => {
    for (const relieve of [
      (r: SessionRunner) => void r.removeChunks(new Set([1n])),
      (r: SessionRunner) => void [r.popOut(), r.popOut()],
    ]) {
      const { runner, adapter } = build({ bulkMax: 4 })
      runner.start()
      for (let i = 0; i < 6; i++) runner.send(chunk('x'))
      await rest()
      runner.popOut() // three wait: more than half, the same episode
      for (let i = 0; i < 3; i++) runner.send(chunk('x'))
      await rest()
      expect(ofKind(adapter.received, 'ErrorFrame')).toHaveLength(1)
      relieve(runner)
      for (let i = 0; i < 6; i++) runner.send(chunk('x'))
      await rest()
      expect(ofKind(adapter.received, 'ErrorFrame')).toHaveLength(2)
    }
  })

  test('who sends hears whether the frame was dropped, and the host only of a queue that was empty', () => {
    const { runner, host } = build({ bulkMax: 2 })
    expect([1, 2, 3].map(() => runner.send(chunk('x')))).toEqual([true, true, false])
    expect(host.ready).toBe(1)
    drain(runner)
    expect(runner.outEmpty).toBe(true)
    runner.send(chunk('x'))
    expect(host.ready).toBe(2)
  })
})

describe('the feeder', () => {
  test('waits for each frame, and goes on after one that failed', async () => {
    const gate = Promise.withResolvers<void>()
    const { runner, adapter } = build({
      onFrame: (f) => {
        if (f.frame !== 'UserMessageFrame') return
        if (f.text === 'slow') return gate.promise
        throw new Error('bad')
      },
    })
    runner.start()
    for (const text of ['slow', 'bad', 'last']) runner.enqueueInbound(new UserMessageFrame({ text }))
    await rest()
    expect(texts(adapter.received)).toEqual(['slow'])
    gate.resolve()
    await rest()
    expect(texts(adapter.received)).toEqual(['slow', 'bad', 'last'])
    expect(logs.lines.map((l) => l.message)).toEqual(Array(2).fill('session: adapter.handleFrame failed for UserMessageFrame'))
  })

  test('an answer passes a feeder that waits', async () => {
    const { runner, adapter } = build({ onFrame: () => new Promise(() => {}) })
    runner.start()
    runner.enqueueInbound(new UserMessageFrame())
    await rest()
    runner.enqueueInbound(new ResponseFrame({ requestId: 1n }))
    expect(names(adapter.received)).toEqual(['UserMessageFrame', 'ResponseFrame'])
  })
})

describe('the end', () => {
  test('cancel waits for a closing that an EndFrame began (issue 306)', async () => {
    const { runner, adapter, host } = build()
    const saved = Promise.withResolvers<void>()
    adapter.onClose = () => saved.promise
    runner.start()
    runner.enqueueInbound(new EndFrame())
    await rest()
    let over = false
    const cancelled = runner.cancel().then(() => (over = true))
    await rest()
    expect([over, host.closed.length]).toEqual([false, 0])
    saved.resolve()
    await cancelled
    await rest()
    expect([adapter.closed, host.closed.length]).toEqual([1, 1])
  })

  test('a socket that closed is no news to the host, and nothing more is handled', async () => {
    const { runner, adapter, host } = build()
    runner.start()
    await rest()
    await runner.cancel()
    runner.enqueueInbound(new UserMessageFrame())
    runner.enqueueInbound(new ResponseFrame())
    await rest()
    expect([adapter.received, adapter.closed, host.closed]).toEqual([[], 1, []])
  })

  test('what onSessionEnd sends still leaves; after it, nothing', async () => {
    const { runner, adapter } = build()
    adapter.onClose = () => void adapter.emitter.send(chunk('bye'))
    runner.start()
    await runner.cancel()
    expect(runner.send(chunk('too late'))).toBe(false)
    expect(texts(drain(runner))).toEqual(['bye'])
  })

  test('an adapter or a host that throws does not stop the closing', async () => {
    const { runner, adapter } = build()
    adapter.onClose = () => Promise.reject(new Error('no'))
    await runner.cancel()
    expect(logs.lines.map((l) => l.message)).toEqual(['session: adapter.close failed'])
  })
})
