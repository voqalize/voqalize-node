/** The rules of the feeder that Python's tests do not name: congestion told once, and closing that crosses itself. */
import { afterEach, beforeEach, expect, test } from 'vitest'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import { SessionRunner, type RunnerHost, type SessionAdapter } from '../../src/internal/runner.ts'
import {
  CancelFrame, EndFrame, RTVIFrame, SpeechChunkFrame, UserMessageFrame, type Frame,
} from '../../src/wire/frames.ts'
import { CONTEXT, rest } from '../support/adapter.ts'
import { captureLogs } from '../support/session.ts'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => void (logs = captureLogs()))
afterEach(() => logs.stop())

/** A runner whose adapter keeps what it is given, and can be told to hold the feeder. */
function open(options: { bulkMax?: number; host?: Partial<RunnerHost>; adapter?: Partial<SessionAdapter> } = {}) {
  const seen: string[] = []
  const closed: SessionRunner[] = []
  const call = { seen, closed, hold: null as Promise<void> | null, runner: undefined as unknown as SessionRunner }
  call.runner = new SessionRunner({
    factory: () => ({
      async handleFrame(frame: Frame) {
        seen.push('message' in frame ? frame.message : 'text' in frame ? frame.text : frame.frame)
        if (frame.frame === 'UserMessageFrame') await call.hold
      },
      settleResponse() {},
      close: async () => void seen.push('close'),
      ...options.adapter,
    }),
    host: { signalReady() {}, closeSession: (r) => void closed.push(r), ...options.host },
    context: CONTEXT,
    clock: new FakeClock(),
    bulkMax: options.bulkMax,
  })
  return call
}
const message = (text: string) => new UserMessageFrame({ turnId: 2n, text })
const app = () => new RTVIFrame({ type: 'client-message' })
const IN_FULL = 'voqalize: inbound queue full; dropping data frames until consumer catches up'
const OUT_FULL = 'voqalize: outbound queue full; dropping data frames until wire catches up'
const count = (list: string[], text: string) => list.filter((x) => x === text).length

test('a full inbound queue is told once, and again only after it was half empty', async () => {
  const call = open({ bulkMax: 4 })
  const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  call.hold = gates[0]!.promise
  call.runner.start()
  call.runner.enqueueInbound(message('first'))
  await rest()
  // The feeder waits. Four wait behind it: one that will hold it again, and three app messages.
  for (const frame of [message('second'), app(), app(), app()]) call.runner.enqueueInbound(frame)
  call.runner.enqueueInbound(app())
  call.runner.enqueueInbound(app())
  await rest()
  expect(count(call.seen, IN_FULL)).toBe(1)

  // One taken: three wait, which is over half of four. Still the same trouble.
  call.hold = gates[1]!.promise
  gates[0]!.resolve()
  await rest()
  expect(call.seen.at(-1)).toBe('second')
  call.runner.enqueueInbound(app())
  call.runner.enqueueInbound(app())
  await rest()
  expect(count(call.seen, IN_FULL)).toBe(1)

  // All taken. The next time is new trouble.
  gates[1]!.resolve()
  await rest()
  call.hold = new Promise(() => {})
  call.runner.enqueueInbound(message('third'))
  await rest()
  for (let i = 0; i < 5; i++) call.runner.enqueueInbound(app())
  await rest()
  expect(count(call.seen, IN_FULL)).toBe(2)
})

test('exactly half empty is enough', async () => {
  const call = open({ bulkMax: 4 })
  const chunk = () => call.runner.send(new SpeechChunkFrame({ speechId: 1n, text: 'x' }))
  expect([chunk(), chunk(), chunk(), chunk(), chunk()]).toEqual([true, true, true, true, false])
  call.runner.popOut()
  expect([chunk(), chunk()]).toEqual([true, false])
  await rest()
  expect(count(call.seen, OUT_FULL)).toBe(1)
  for (let i = 0; i < 2; i++) call.runner.popOut()
  expect([chunk(), chunk(), chunk()]).toEqual([true, true, false])
  await rest()
  expect(count(call.seen, OUT_FULL)).toBe(2)
})

test('the priority lanes hold 32, and say which one is full', () => {
  const { runner } = open()
  for (let i = 0; i < 32; i++) runner.enqueueInbound(new CancelFrame())
  expect(() => runner.enqueueInbound(new CancelFrame())).toThrow('inbound priority lane overflow at 32')
  const names = (lane: () => void): string => {
    try {
      for (let i = 0; i < 40; i++) lane()
    } catch (error) {
      return (error as Error).message
    }
    return ''
  }
  expect(names(() => runner.send(new CancelFrame()))).toContain('outbound priority lane overflow at 32')
})

test('the host is not told of the end when it began the closing itself', async () => {
  const gate = Promise.withResolvers<void>()
  const call: ReturnType<typeof open> = open({ adapter: { handleFrame: () => gate.promise } })
  call.runner.start()
  call.runner.enqueueInbound(new EndFrame())
  await rest()
  const over = call.runner.cancel()
  gate.resolve()
  await over
  await rest()
  expect(call.closed).toEqual([])
})

test('a host that throws at the end is logged', async () => {
  const call = open({ host: { closeSession: () => { throw new Error('host') } } })
  call.runner.start()
  call.runner.enqueueInbound(new EndFrame())
  await rest()
  expect(logs.lines).toMatchObject([{ level: 'ERROR', message: 'session: host.closeSession threw' }])
})

test('nothing reaches the brain once the closing began, also not that a queue was full', async () => {
  const call = open({ bulkMax: 1 })
  call.runner.start()
  for (const text of ['a', 'b']) call.runner.send(new SpeechChunkFrame({ speechId: 1n, text }))
  void call.runner.cancel()
  call.runner.enqueueInbound(message('late'))
  await rest()
  expect(call.seen).toEqual(['close'])
})

test('release lets go of what was not sent, and nothing is queued after it', () => {
  const { runner } = open()
  for (const frame of [new SpeechChunkFrame({ speechId: 1n, text: 'x' }), new EndFrame()]) runner.send(frame)
  runner.release()
  expect([runner.outEmpty, runner.popOut(), runner.send(app())]).toEqual([true, null, false])
})
