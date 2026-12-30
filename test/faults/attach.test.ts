/** What a broken network does to calls under `attach`, over real sockets. */
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { ConformanceBrain, COUNT_SLOWLY } from '../../src/conformance/reference.ts'
import {
  attach,
  SpeechChunk,
  SpeechEnd,
  SpeechStart,
  type ErrorSignal,
  type Session,
  type Speech,
  type Turn,
  type UserMessage,
} from '../../src/index.ts'
import { Caller } from '../support/caller.ts'
import { FaultProxy } from '../support/fault-proxy.ts'

const FLOOD = { chunks: 2_000, chars: 10_000 }

/** The reference brain, which also tells what became of its call. */
class Watched extends ConformanceBrain {
  readonly log: string[] = []
  readonly errors: ErrorSignal[] = []
  ended = 0
  /** How many chunks of `flood` were taken so far. */
  flooded = 0
  readonly #ending = Promise.withResolvers<void>()
  readonly over = this.#ending.promise

  override onSessionStart(session: Session): void {
    calls.set(String(session.init['caller']), this)
  }

  override async *onUserMessage(session: Session, msg: UserMessage, turn: Turn): AsyncGenerator<Speech, void, void> {
    turn.signal.addEventListener('abort', () => this.log.push(`${msg.text}: aborted`))
    try {
      if (msg.text === 'flood') {
        yield new SpeechStart()
        while (this.flooded < FLOOD.chunks) {
          yield new SpeechChunk('x'.repeat(FLOOD.chars))
          this.flooded++
        }
        yield new SpeechEnd()
      } else yield* super.onUserMessage(session, msg, turn)
    } finally {
      this.log.push(`${msg.text}: left`)
    }
  }

  override onError(_: Session, error: ErrorSignal): void {
    this.errors.push(error)
  }

  override onSessionEnd(): void {
    this.ended++
    this.#ending.resolve()
  }
}

let calls: Map<string, Watched>
let callers: Caller[]
let server: Server
let stop: AbortController
let proxy: FaultProxy
let direct: string
let faulty: string

beforeEach(async () => {
  calls = new Map()
  callers = []
  server = createServer()
  stop = new AbortController()
  attach(server, { path: '/brain', brain: () => new Watched(), allowUnverified: true, signal: stop.signal })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  proxy = await FaultProxy.start(port)
  direct = `ws://127.0.0.1:${port}/brain`
  faulty = `ws://127.0.0.1:${proxy.port}/brain`
})

afterEach(async () => {
  for (const caller of callers) caller[Symbol.dispose]()
  stop.abort()
  await proxy[Symbol.asyncDispose]()
  // Comes only when no socket of any call is left.
  await new Promise((resolve) => server.close(resolve))
})

async function dial(url: string, name: string): Promise<Caller> {
  const caller = await Caller.start(url, name)
  callers.push(caller)
  await caller.until(() => caller.words(1n) !== '', 'the greeting came')
  return caller
}
const brain = (name: string): Watched => calls.get(name) ?? expect.fail(`no call ${name}`)

test('a cut in the middle of a turn ends that call, and no other', async () => {
  const [lost, kept] = [await dial(faulty, 'lost'), await dial(direct, 'kept')]
  const turn = lost.say(COUNT_SLOWLY)
  await lost.until(() => lost.words(turn) !== '', 'it speaks')
  proxy.cut()
  await brain('lost').over
  await expect.poll(() => brain('lost').log).toEqual([`${COUNT_SLOWLY}: aborted`, `${COUNT_SLOWLY}: left`])
  expect(brain('lost').ended).toBe(1)
  expect(await kept.answered(kept.say('say still here'))).toBe('still here')
  expect(brain('kept').ended).toBe(0)
})

test.each([1, 5])('frames that arrive in pieces of %i bytes are the same call', async (bytes) => {
  proxy.split(bytes)
  const caller = await dial(faulty, 'pieces')
  expect(await caller.answered(caller.say('say नमस्ते 🙂'))).toBe('नमस्ते 🙂')
  await caller.hangUp()
  expect(caller.closed?.code).toBe(1000)
  await brain('pieces').over
})

test('frames that arrive late keep their order, and an interruption still cuts', async () => {
  proxy.delay(25)
  const caller = await dial(faulty, 'late')
  const cut = caller.say(COUNT_SLOWLY)
  await caller.until(() => caller.words(cut) !== '', 'it speaks')
  caller.interrupt()
  expect(await caller.answered(caller.say('say next'))).toBe('next')
  expect(brain('late').log.slice(0, 2)).toEqual([`${COUNT_SLOWLY}: aborted`, `${COUNT_SLOWLY}: left`])
})

test('a peer that reads no more costs a bounded queue, and its call goes on when it reads again', async () => {
  const caller = await dial(faulty, 'slow')
  proxy.stopReading()
  const turn = caller.say('flood')
  await expect.poll(() => brain('slow').flooded, { timeout: 5_000 }).toBe(FLOOD.chunks)
  expect(brain('slow').errors.map((e) => [e.code, e.fatal])).toEqual([['overload', false]])
  proxy.readAgain()
  // Only chunks may be dropped. The speech still ends, and the next turn is answered in full.
  const words = await caller.answered(turn)
  expect(words.length).toBeGreaterThan(0)
  expect(words.length).toBeLessThan(FLOOD.chunks * FLOOD.chars)
  expect(await caller.answered(caller.say('say fine'))).toBe('fine')
})

test('a peer that reads no more and then goes does not hold its call', async () => {
  const caller = await dial(faulty, 'stuck')
  proxy.stopReading()
  caller.say('flood')
  await expect.poll(() => brain('stuck').flooded, { timeout: 5_000 }).toBe(FLOOD.chunks)
  proxy.cut()
  await brain('stuck').over
  expect(brain('stuck').ended).toBe(1)
})

test('stopping the server ends a call whose peer is gone without a word, or reads no more', async () => {
  const other = await FaultProxy.start((server.address() as AddressInfo).port)
  try {
    await dial(faulty, 'gone')
    const stuck = await dial(`ws://127.0.0.1:${other.port}/brain`, 'stuck')
    proxy.leaveHalfOpen()
    other.stopReading()
    stuck.say('flood')
    await expect.poll(() => brain('stuck').flooded, { timeout: 5_000 }).toBe(FLOOD.chunks)
    expect(brain('gone').ended).toBe(0)
    stop.abort()
    await Promise.all([brain('gone').over, brain('stuck').over])
  } finally {
    await other[Symbol.asyncDispose]()
  }
})

test('bytes that are no frame, and text, are skipped', async () => {
  const caller = await dial(direct, 'noise')
  caller.ws.send(Buffer.from([0xff, 0x01]))
  caller.ws.send('some text')
  caller.ws.send(Buffer.alloc(0))
  expect(await caller.answered(caller.say('say ok'))).toBe('ok')
})

test('a message over 1 MiB closes that socket, and only its call', async () => {
  const [big, other] = [await dial(direct, 'big'), await dial(direct, 'other')]
  big.ws.send(Buffer.alloc((1 << 20) + 1))
  await big.until(() => big.closed !== null, 'the socket is closed')
  expect(big.closed?.code).toBe(1009)
  await brain('big').over
  expect(await other.answered(other.say('say ok'))).toBe('ok')
})

test('a peer that goes before it says a word leaves nothing', async () => {
  const caller = new Caller(faulty, 'silent')
  callers.push(caller)
  await caller.until(() => caller.ws.readyState === caller.ws.OPEN, 'the socket is open')
  proxy.cut()
  await caller.until(() => caller.closed !== null, 'the socket is closed')
  expect(calls.size).toBe(0)
  // `afterEach` waits until the server has no socket left.
})
