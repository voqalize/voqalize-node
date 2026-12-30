/** The signal of a turn: a real AbortSignal, whose listeners cannot end the process. */
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { guarded } from '../../src/internal/guarded-signal.ts'
import { TurnRun } from '../../src/internal/turn.ts'
import { CONTEXT, rest } from '../support/adapter.ts'
import { captureLogs } from '../support/session.ts'

let logs: ReturnType<typeof captureLogs>
/** What would have ended the process. */
let fatal: unknown[]
let others: NodeJS.UncaughtExceptionListener[]
const keep = (error: unknown): void => void fatal.push(error)
beforeEach(() => {
  logs = captureLogs()
  fatal = []
  others = process.listeners('uncaughtException')
  process.removeAllListeners('uncaughtException')
  process.on('uncaughtException', keep).on('unhandledRejection', keep)
})
afterEach(async () => {
  await rest()
  process.off('uncaughtException', keep).off('unhandledRejection', keep)
  for (const other of others) process.on('uncaughtException', other)
  logs.stop()
  expect(fatal).toEqual([])
})

const open = () => {
  const controller = new AbortController()
  return { controller, signal: guarded(controller.signal) }
}
const boom = (): never => { throw new Error('customer') }

test.each<[string, (signal: AbortSignal) => void]>([
  ['a function', (s) => s.addEventListener('abort', boom)],
  ['an object', (s) => s.addEventListener('abort', { handleEvent: boom })],
  ['an object without handleEvent', (s) => s.addEventListener('abort', {} as EventListenerObject)],
  ['onabort', (s) => { s.onabort = boom }],
  ['an async function', (s) => s.addEventListener('abort', async () => boom())],
  ['an async onabort', (s) => { s.onabort = async () => boom() }],
])('%s that fails is logged, and the next listener is called', async (_, listen) => {
  const { controller, signal } = open()
  const called: string[] = []
  listen(signal)
  signal.addEventListener('abort', () => void called.push('next'))
  controller.abort()
  await rest()
  expect(called).toEqual(['next'])
  expect(logs.lines).toMatchObject([{ level: 'ERROR', message: 'brain: a listener of turn.signal failed' }])
})

test('the line carries the ids of the call and the turn, when the turn ends by itself too', async () => {
  for (const cut of [true, false]) {
    const run = new TurnRun({
      turnId: 7, context: CONTEXT, onSpeech() {}, onSettled() {},
      speak: async ({ signal, race }) => {
        signal.addEventListener('abort', async () => { await rest(1); boom() })
        if (cut) await race(new Promise<never>(() => {}))
      },
    })
    const finished = run.start()
    if (cut) run.cut()
    await finished
    await rest()
    expect(logs.lines.filter((l) => l.level === 'ERROR').at(-1)).toMatchObject({ call: { sessionId: 's', turnId: 7 }, error: { message: 'customer' } })
  }
  expect(logs.lines.filter((l) => l.level === 'ERROR')).toHaveLength(2)
})

test('a listener is called as by Node: this, the event, and handleEvent as it is then', () => {
  const { controller, signal } = open()
  const seen: unknown[] = []
  const object = { handleEvent(_: Event) { seen.push('old') } }
  signal.addEventListener('abort', function (this: AbortSignal, event) { seen.push(this === signal, event.type, event.target === signal) })
  signal.addEventListener('abort', object)
  object.handleEvent = function (event) { seen.push(this === object, event.type) }
  controller.abort('why')
  expect(seen).toEqual([true, 'abort', true, true, 'abort'])
  expect([signal.aborted, signal.reason]).toEqual([true, 'why'])
})

test('the same listener twice is one, capture makes another, and each can be removed', () => {
  const counted = (change: (signal: AbortSignal, listener: () => void) => void): number => {
    const { controller, signal } = open()
    let calls = 0
    const listener = (): void => void calls++
    signal.addEventListener('abort', listener)
    signal.addEventListener('abort', listener)
    signal.addEventListener('abort', listener, { capture: true })
    change(signal, listener)
    controller.abort()
    return calls
  }
  expect(counted(() => {})).toBe(2)
  expect(counted((s, l) => s.removeEventListener('abort', l))).toBe(1)
  expect(counted((s, l) => s.removeEventListener('abort', l, true))).toBe(1)
  expect(counted((s, l) => { s.onabort = l })).toBe(3)
  expect(counted((s, l) => { s.onabort = l; s.removeEventListener('abort', l) })).toBe(2)
})

test('the options once and signal, and null for a listener', () => {
  const { controller, signal } = open()
  const seen: string[] = []
  const off = new AbortController()
  signal.addEventListener('other', () => void seen.push('once'), { once: true })
  signal.addEventListener('other', () => void seen.push('until'), { signal: off.signal })
  signal.addEventListener('abort', null as never)
  signal.removeEventListener('abort', null as never)
  signal.dispatchEvent(new Event('other'))
  signal.dispatchEvent(new Event('other'))
  off.abort()
  signal.dispatchEvent(new Event('other'))
  expect(seen).toEqual(['once', 'until', 'until'])
  controller.abort()
})

test('onabort is read back, replaced, and taken away', () => {
  const { controller, signal } = open()
  const seen: string[] = []
  const second = (): void => void seen.push('second')
  expect(signal.onabort).toBeNull()
  signal.onabort = () => void seen.push('first')
  signal.onabort = second
  expect(signal.onabort).toBe(second)
  controller.abort()
  expect(seen).toEqual(['second'])
  const other = open()
  other.signal.onabort = second
  other.signal.onabort = null
  other.controller.abort()
  expect([other.signal.onabort, seen]).toEqual([null, ['second']])
})

test('events.once waits for it, and AbortSignal.any follows it', async () => {
  const { controller, signal } = open()
  const event = once(signal, 'abort')
  const derived = AbortSignal.any([signal, new AbortController().signal])
  controller.abort(new Error('cut'))
  expect(await event).toMatchObject([{ type: 'abort' }])
  expect([derived.aborted, derived.reason]).toEqual([true, signal.reason])
  expect(signal).toBeInstanceOf(AbortSignal)
})

test('a real fetch takes it, and stops', async () => {
  const closed = Promise.withResolvers<void>()
  const asked = Promise.withResolvers<void>()
  const server = createServer((_request, response) => {
    response.on('close', closed.resolve)
    asked.resolve()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const { controller, signal } = open()
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
    const answer = fetch(new Request(url, { signal })).catch((error: unknown) => error)
    const direct = fetch(url, { signal }).catch((error: unknown) => error)
    await asked.promise
    const reason = new Error('cut')
    controller.abort(reason)
    expect(await direct).toBe(reason)
    expect(await answer).toBe(reason)
    await closed.promise
  } finally {
    server.closeAllConnections()
    server.close()
  }
})
