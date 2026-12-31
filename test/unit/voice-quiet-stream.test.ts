/** The limit on the silence of a stream, by itself. `openai-trouble.test.ts` has it with the real package. */
import { expect, test } from 'vitest'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import { limitQuiet } from '../../src/voice/quiet-stream.ts'

/** A stream that gives `steps` numbers and then stands still. */
function source(steps: number) {
  let given = 0
  const seen = { closed: 0 }
  const stream: AsyncIterable<number> = {
    [Symbol.asyncIterator]: () => ({
      next: () => (given < steps ? Promise.resolve({ done: false, value: given++ }) : new Promise(() => {})),
      return: () => (seen.closed++, Promise.reject(new Error('closing failed'))),
    }),
  }
  return { stream, seen }
}
const limited = (stream: AsyncIterable<number>, ms: number, clock = new FakeClock()) =>
  ({ clock, steps: limitQuiet(stream, { ms, clock, quietError: () => new Error('quiet') }) })

test('a stream that stands still is closed, and nobody waits for that', async () => {
  const { stream, seen } = source(1)
  const { clock, steps } = limited(stream, 50)
  expect(await steps.next()).toEqual({ done: false, value: 0 })
  expect(clock.nextDue()).toBeNull()
  const next = steps.next()
  expect(clock.fireBy(50)).toBe(true)
  await expect(next).rejects.toThrow('quiet')
  expect(seen.closed).toBe(1)
  expect(await steps.next()).toEqual({ done: true, value: undefined })
})

test('a process that stood still gives the stream that time back, once', async () => {
  const waiting = Promise.withResolvers<IteratorResult<number>>()
  const stream = { [Symbol.asyncIterator]: () => ({ next: () => waiting.promise }) }
  const { clock, steps } = limited(stream, 50)
  const next = steps.next()
  clock.moveTo(80)
  expect(clock.fireNext()).toBe(true)
  expect(clock.nextDue()).toBe(110)
  waiting.resolve({ done: false, value: 7 })
  expect(await next).toEqual({ done: false, value: 7 })
  expect(clock.nextDue()).toBeNull()

  const still = limited(source(0).stream, 50)
  const quiet = still.steps.next()
  still.clock.moveTo(500)
  still.clock.fireNext()
  expect(still.clock.nextDue()).toBe(550)
  still.clock.moveTo(900)
  still.clock.fireNext()
  await expect(quiet).rejects.toThrow('quiet')
})

test('a reader that leaves closes the stream', async () => {
  const { stream, seen } = source(1)
  const { steps } = limited(stream, 50)
  await steps.next()
  await expect(steps.return()).rejects.toThrow('closing failed')
  expect(seen.closed).toBe(1)
})

test.each([Infinity, NaN, 2 ** 31])('%s ms is no limit: a timer of Node would fire at once', async (ms) => {
  const { clock, steps } = limited(source(0).stream, ms)
  void steps.next()
  await Promise.resolve()
  expect(clock.nextDue()).toBeNull()
})
