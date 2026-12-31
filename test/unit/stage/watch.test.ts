/** When `Stage.watch` ends: with its call, or with its signal. Nothing of it stays behind. */
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Brain, type Session } from '../../../src/index.ts'
import type { Stage, StageResult } from '../../../src/stage/index.ts'
import { sleepOn } from '../../../src/stage/sleep.ts'
import { FakeClock } from '../../../parity/runners/fake/clock.ts'
import { EndFrame } from '../../../src/wire/frames.ts'
import { rest } from '../../support/adapter.ts'
import { hostedCall } from '../../support/hosted-call.ts'
import { captureLogs } from '../../support/session.ts'
import { makeStage } from '../../support/stage.ts'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  logs = captureLogs()
})
afterEach(() => {
  logs.stop()
  vi.useRealTimers()
})
const bad = () => logs.lines.filter(({ level }) => level === 'WARNING' || level === 'ERROR')

class Shop extends Brain {
  readonly made = makeStage({ clock: undefined })
  readonly expired: string[] = []
  readonly events: string[] = []
  watching: Promise<void> | null = null

  // As `test/examples/shop-brain.ts` starts it.
  override onSessionStart(session: Session): void {
    this.watching = this.made.stage.watch((result) => void this.expired.push(result.callRef))
    session.background(this.watching)
    void this.watching.then(() => this.events.push('watch is over'))
  }
  override onUserMessage(): void {}
  override onSessionEnd(): void {
    this.events.push('session end')
  }
}

test('in a call it tells what is overdue, and ends quietly with the call', async () => {
  const calls = [hostedCall('a', new Shop()), hostedCall('b', new Shop())] as const
  for (const call of calls) await call.start()
  expect(vi.getTimerCount()).toBe(2)
  const [a, b] = calls.map(({ brain }) => brain) as [Shop, Shop]
  a.made.stage.send('core.show', {})
  await vi.advanceTimersByTimeAsync(9_999)
  expect(a.expired).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(a.expired).toEqual(['c1'])

  await calls[0].send(new EndFrame())
  await calls[0].over
  expect(a.events).toEqual(['watch is over', 'session end'])
  // The other call goes on.
  expect(vi.getTimerCount()).toBe(1)
  b.made.stage.send('core.show', {})
  await vi.advanceTimersByTimeAsync(10_250)
  expect(b.expired).toEqual(['c1'])
  await calls[1].send(new EndFrame())
  await calls[1].over
  expect(vi.getTimerCount()).toBe(0)
  expect(bad().map(({ message }) => message)).toEqual(Array(2).fill('stage: c1 core.show never answered (last phase none); unknown'))
  expect(logs.lines.filter(({ message }) => message.includes('background'))).toEqual([])
})

/** Outside a call. */
function watching(stage: Stage, onExpired: (result: StageResult) => Promise<void> | void, sleep?: () => Promise<void>) {
  const stop = new AbortController()
  let isOver = false
  const over = stage.watch(onExpired, { signal: stop.signal, sleep }).then(() => { isOver = true })
  return { stop, over, isOver: () => isOver }
}

test('outside a call it ends with its signal, and leaves no timer', async () => {
  const { stage } = makeStage()
  const { stop, over, isOver } = watching(stage, () => {})
  await vi.advanceTimersByTimeAsync(60_000)
  expect([isOver(), vi.getTimerCount()]).toEqual([false, 1])
  stop.abort()
  await over
  expect(vi.getTimerCount()).toBe(0)
})

test('each wait takes its timer and its listener with it', async () => {
  const clock = new FakeClock()
  const { signal } = new AbortController()
  const [added, removed] = [vi.spyOn(signal, 'addEventListener'), vi.spyOn(signal, 'removeEventListener')]
  const slept = sleepOn(clock, 5, signal)
  expect(clock.fireBy(5)).toBe(true)
  await slept
  expect(clock.nextDue()).toBeNull()
  expect(removed.mock.calls[0]!.slice(0, 2)).toEqual(added.mock.calls[0]!.slice(0, 2))
})

test('a signal that is aborted already starts nothing', async () => {
  const { stage } = makeStage()
  const sleep = vi.fn(async () => {})
  await stage.watch(() => {}, { signal: AbortSignal.abort(), sleep })
  expect(sleep).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

test('it does not wait for a sleep or a callback that hangs, and tells nothing after its end', async () => {
  const hangs = new Promise<void>(() => {})
  const slept = watching(makeStage().stage, () => {}, () => hangs)
  slept.stop.abort()
  await slept.over

  const { stage, clock } = makeStage()
  stage.send('core.show', {})
  stage.send('core.show', {})
  clock.ms += 60_000
  const told: string[] = []
  const called = watching(stage, (result) => { told.push(result.callRef); return hangs }, async () => {})
  await rest()
  expect(told).toEqual(['c1'])
  called.stop.abort()
  await called.over
  await rest()
  expect(told).toEqual(['c1'])
})

test('a callback that fails ends it with that error, which nobody has to catch', async () => {
  const { stage, clock } = makeStage()
  stage.send('core.show', {})
  clock.ms += 60_000
  const failed = new Error('mine')
  const over = stage.watch(async () => { throw failed }, { sleep: async () => {} })
  await rest()
  await expect(over).rejects.toBe(failed)
})
