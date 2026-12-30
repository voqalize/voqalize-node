import { AsyncResource } from 'node:async_hooks'
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { MessageChannel } from 'node:worker_threads'
import { promisify } from 'node:util'
import { brotliCompress, createGzip, gunzip, gzip, gzipSync, zstdCompress } from 'node:zlib'
import { afterEach, describe, expect, test } from 'vitest'
import { FakeClock } from './fake/clock.ts'
import { SETTLE_RULE, SettleError, Watch, type SettleRule } from './settle.ts'
import { awaits, outcomes, rounds, slowHash, WANT, weakRule } from './settle-proof.ts'

let watch: Watch
afterEach(() => watch.stop())

/** Starts `work` as the session's and says whether it was over when the rule said "settled". */
async function overWhenSettled(work: () => Promise<unknown>, rule?: SettleRule): Promise<boolean> {
  watch = new Watch(rule)
  watch.start()
  let over = false
  watch.run(() => void work().then(() => (over = true)))
  await watch.settled()
  return over
}

describe('settled means over', () => {
  const work: Record<string, () => Promise<unknown>> = {
    'nothing at all': async () => {},
    '100,000 awaits in a row': () => awaits(100_000),
    'a promise resolved from a microtask, and so on, 10,000 deep': () => {
      const nest = (n: number): Promise<void> =>
        new Promise((resolve) => queueMicrotask(() => (n === 0 ? resolve() : void nest(n - 1).then(resolve))))
      return nest(10_000)
    },
    'process.nextTick, 10,000 in a row': () =>
      new Promise<void>((resolve) => {
        const tick = (n: number): void => (n === 0 ? resolve() : process.nextTick(tick, n - 1))
        tick(10_000)
      }),
    'a producer that yields 500 times through setImmediate': () => rounds(500),
    'yields and long chains, mixed': async () => {
      for (let i = 0; i < 50; i++) {
        await rounds(1)
        await awaits(1_000)
      }
    },
    'a slow job on the thread pool': () => slowHash(2 ** 15),
    'crypto.subtle': () => crypto.subtle.digest('SHA-256', new Uint8Array(1 << 20)),
    'zlib': () => promisify(gzip)(Buffer.alloc(1 << 20)),
    'reading a file': () => readFile(import.meta.filename),
    'a file, then rounds, then a hash': async () => {
      await readFile(import.meta.filename)
      await rounds(10)
      await slowHash(2 ** 12)
      await rounds(10)
    },
    'an import': () => import('node:readline'),
    'a message through a port': () =>
      new Promise<void>((resolve) => {
        const { port1, port2 } = new MessageChannel()
        port1.once('message', () => {
          port1.close()
          resolve()
        })
        port2.postMessage(1)
      }),
  }
  const zipped: Record<string, () => Promise<unknown>> = {
    brotli: () => promisify(brotliCompress)(Buffer.alloc(3e6, 1)),
    'zstd, in several jobs': () => promisify(zstdCompress)(Buffer.alloc(3e7, 1)),
    'gzipSync': async () => gzipSync('x'),
    'an input that is not gzip': () => promisify(gunzip)('not gzip').catch(() => {}),
    'CompressionStream': () =>
      new Response(new Blob([Buffer.alloc(3e6)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer(),
    'a stream left open, between two writes': () => new Promise((resolve) => createGzip().resume().write('x', resolve)),
    'a stream left open and never used': async () => createGzip(),
    'a stream destroyed while its job runs': async () => {
      const zip = createGzip()
      zip.write(Buffer.alloc(3e7, 1))
      await rounds(1)
      zip.destroy()
    },
  }
  test.each(Object.keys(zipped))('zlib: %s', async (name) => {
    const began = performance.now()
    expect(await overWhenSettled(zipped[name]!)).toBe(true)
    expect(performance.now() - began).toBeLessThan(5_000) // not given up on after 20 s
  })
  test('reading a blob, whose reader outlives it', async () => {
    const kept: unknown[] = [] // so that no garbage collection helps
    let size = 0
    const read = async (): Promise<void> => {
      const stream = new Blob([Buffer.alloc(3e6)]).stream()
      kept.push(stream)
      for await (const chunk of stream) size += chunk.length
    }
    expect(await overWhenSettled(read)).toBe(true)
    expect([size, kept.length]).toEqual([3e6, 1])
  })

  test('zlib: the second job of a stream that was idle', async () => {
    let zip!: ReturnType<typeof createGzip>
    expect(await overWhenSettled(async () => {
      zip = createGzip().resume()
      await new Promise((resolve) => zip.write('x', resolve))
      await rounds(5)
      await new Promise((resolve) => zip.write(Buffer.alloc(3e7, 1), resolve))
    })).toBe(true)
    let over = false
    watch.run(() => zip.write(Buffer.alloc(3e7, 1), () => (over = true)))
    await watch.settled()
    expect(over).toBe(true)
  })

  test.each(Object.keys(work))('%s', async (name) => {
    expect(await overWhenSettled(work[name]!)).toBe(true)
    expect(watch.problems).toEqual([])
  })
})

test('a promise that never settles is settled: the session waits for the outside', async () => {
  expect(await overWhenSettled(() => new Promise(() => {}))).toBe(false)
})

test('an AsyncResource that JavaScript made is not work', async () => {
  const kept: AsyncResource[] = []
  expect(await overWhenSettled(async () => void kept.push(new AsyncResource('CARRIER')))).toBe(true)
  expect(kept).toHaveLength(1)
})

test('work left over from an earlier session is not waited for', async () => {
  let on = true
  const spin = (): void => void (on && setImmediate(spin))
  watch = new Watch()
  watch.start()
  watch.run(spin)
  watch.stop()
  expect(await overWhenSettled(() => rounds(5))).toBe(true)
  on = false
})

test('a real timer is reported with its place, and not waited for', async () => {
  let timer: NodeJS.Timeout | undefined
  expect(await overWhenSettled(() => new Promise((r) => (timer = setTimeout(r, 60_000))))).toBe(false)
  clearTimeout(timer)
  expect(watch.problems).toEqual([expect.stringMatching(/a real timer was started \(settle\.test\.ts:\d+\)/)])
})

test('what never becomes quiet is an error', async () => {
  let on = true
  const spin = (): void => void (on && setImmediate(spin))
  watch = new Watch()
  watch.start()
  watch.run(spin)
  const error = await watch.settled().catch((e: unknown) => e)
  expect(error).toBeInstanceOf(SettleError)
  expect(String(error)).toMatch(/still outstanding: \d+ Immediate\. Either it is still running, or Node keeps it/)
  on = false
})

describe('what the rule cannot see', () => {
  test("V8's own jobs: this one is still running when the rule says settled", async () => {
    const buffer = new Int32Array(new SharedArrayBuffer(4))
    const wait = (): Promise<unknown> => {
      const result = Atomics.waitAsync(buffer, 0, 0, 50)
      return Promise.resolve(result.value)
    }
    expect(await overWhenSettled(wait)).toBe(false)
  })
})

describe('stability', () => {
  test('the same case many times gives one result, and the right one', { timeout: 120_000 }, async () => {
    expect([...(await outcomes(200))]).toEqual([[JSON.stringify(WANT), 200]])
  })

  test('1,000 times in a process of its own, where unowned work counts too', { timeout: 300_000 }, async () => {
    const { VITEST: _, ...env } = process.env
    const script = new URL('settle-proof.ts', import.meta.url).pathname
    const { stdout } = await promisify(execFile)(process.execPath, [script, '1000'], { env })
    expect(stdout).toContain('1 different result(s), 1000 as expected')
  })

  test('CI tells a weak rule that was caught from a script that broke', { timeout: 60_000 }, async () => {
    const { VITEST: _, ...env } = process.env
    const script = new URL('settle-proof.ts', import.meta.url).pathname
    const exit = (...args: string[]): Promise<unknown> =>
      promisify(execFile)(process.execPath, [script, ...args], { env }).then(() => 0, (error: { code: unknown }) => error.code)
    expect(await Promise.all([exit('3', '--rounds', '1'), exit('3', '--round', '1'), exit('3', '--rounds', 'x'), exit('3')])).toEqual([3, 1, 1, 0])
  })

  // The checks above can fail: a rule that only counts rounds without visible activity does not pass.
  test.each([1, 3, 5, 10])('a rule of %i quiet rounds that does not follow the work is caught', async (n) => {
    expect((await outcomes(20, weakRule(n))).get(JSON.stringify(WANT)) ?? 0).toBe(0)
  })
})

test('work with no owner counts, unless the process is shared with vitest', async () => {
  const strict = { ...SETTLE_RULE, countUnowned: true }
  for (const [rule, waits] of [[strict, true], [{ ...strict, countUnowned: false }, false]] as const) {
    watch = new Watch(rule)
    watch.start()
    let over = false
    void rounds(50).then(() => (over = true)) // not inside watch.run
    await watch.settled()
    expect(over).toBe(waits)
    watch.stop()
  }
})

test('the fake clock says so when it does not fire what is due', () => {
  const clock = new FakeClock()
  clock.setTimer(() => {}, 10)
  expect(clock.fireBy(9)).toBe(false)
  Object.assign(clock, { fireNext: () => false })
  expect(() => clock.fireBy(10)).toThrow('does not fire')
})

test('the fake clock: time and firing', () => {
  const clock = new FakeClock()
  const fired: string[] = []
  clock.setTimer(() => fired.push('late'), 20)
  clock.setTimer(() => fired.push('first'), 10)
  clock.setTimer(() => fired.push('second'), 10)
  const cancelled = clock.setTimer(() => fired.push('never'), 10)
  cancelled.cancel()
  cancelled.cancel()
  expect(clock.fireNext()).toBe(false)
  expect(clock.nextDue()).toBe(10)
  const wall = clock.wall()
  clock.moveTo(10)
  expect([clock.now(), clock.wall() - wall]).toEqual([10, 10])
  while (clock.fireNext());
  expect(fired).toEqual(['first', 'second'])
  clock.moveTo(5)
  expect(clock.now()).toBe(10)
  expect(() => clock.setTimer(() => {}, NaN)).toThrow(RangeError)
})
