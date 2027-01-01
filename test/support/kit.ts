/**
 * The conformance kit against a brain in memory, in time that the test moves: a run that waits 40 seconds
 * takes milliseconds. Between the two is a line that can change, hold back, add or cut messages, so a test
 * plays a brain that is broken in one way.
 */
import { onTestFinished } from 'vitest'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import type { Brain } from '../../src/brain.ts'
import { generateKeypair, type DirectConnection } from '../../src/conformance/connection.ts'
import { ConnectionClosed } from '../../src/conformance/errors.ts'
import { ConformanceBrain } from '../../src/conformance/reference.ts'
import { runSuiteWith, type Report, type RunSuiteOptions } from '../../src/conformance/report.ts'
import { ScenarioContext, type ScenarioInternals } from '../../src/conformance/scenarios.ts'
import { hostSession } from '../../src/hosting/run-session.ts'
import { verifyTokenAt } from '../../src/hosting/token.ts'
import type { Frame } from '../../src/wire/frames.ts'
import { WireSerializer } from '../../src/wire/serializer.ts'
import { rest } from './adapter.ts'

const codec = new WireSerializer()
const KEYS = generateKeypair()

/** Something on the wire: a message, or bytes that are none. */
export type Sent = Frame | Uint8Array

/** One call's line, for a fault that does more than change what passes. */
export interface Line {
  /** Whether the call's token is one to accept. A brain that takes any may still look. */
  readonly isTokenGood: boolean
  toKit(sent: Sent): void
  toBrain(sent: Sent): void
  /** Does this later, in the time of the test. */
  later(ms: number, does: () => void): void
  /** The brain's side closes, or with 1006 is gone. */
  hangUp(code: number, reason?: string): void
}

/** What a fault does with each message. What it returns goes on in its place. */
export interface Tap {
  readonly opened?: (() => void) | undefined
  readonly fromKit?: ((frame: Frame) => readonly Sent[]) | undefined
  readonly fromBrain?: ((frame: Frame) => readonly Sent[]) | undefined
}

export interface BrainUnderTest {
  /** The reference brain by default. */
  readonly brain?: (() => Brain) | undefined
  /** Made anew for each call. */
  readonly tap?: ((line: Line) => Tap) | undefined
  /** Lets every token in. */
  readonly acceptsAnyToken?: boolean | undefined
}

/** One end of something that carries messages. */
class Inbox {
  readonly #messages: Uint8Array[] = []
  #end: Error | null = null
  #arrived = Promise.withResolvers<void>()

  put(message: Uint8Array): void {
    if (this.#end !== null) return
    this.#messages.push(message)
    this.#arrived.resolve()
  }

  end(error: Error): void {
    this.#end ??= error
    this.#arrived.resolve()
  }

  get ended(): Error | null {
    return this.#end
  }

  async take(): Promise<Uint8Array> {
    while (this.#messages.length === 0) {
      if (this.#end !== null) throw this.#end
      this.#arrived = Promise.withResolvers()
      await this.#arrived.promise
    }
    return this.#messages.shift()!
  }
}

const bytes = (sent: Sent): Uint8Array => (sent instanceof Uint8Array ? sent : codec.serialize(sent))

/** The part of a `DirectConnection` that the driver uses. */
class MemoryConnection {
  closeCode: number | null = null
  readonly #forKit = new Inbox()
  readonly #forBrain = new Inbox()
  readonly #tap: Tap
  readonly #begin: () => void

  constructor(under: BrainUnderTest, sessionId: string, token: string | null, clock: FakeClock) {
    const check = (allowUnverified: boolean) => verifyTokenAt(token, sessionId, { publicKeys: [KEYS.publicPem], allowUnverified }, clock) !== null
    const line: Line = {
      isTokenGood: check(false),
      toKit: (sent) => this.#forKit.put(bytes(sent)),
      toBrain: (sent) => this.#forBrain.put(bytes(sent)),
      later: (ms, does) => void clock.setTimer(does, ms),
      hangUp: (code, reason = '') => this.#end(code, reason, false),
    }
    this.#tap = under.tap?.(line) ?? {}
    this.#begin = () => {
      if (!check(under.acceptsAnyToken === true)) return line.hangUp(4000, 'unauthorized')
      const brain = (): Brain => {
        const made = (under.brain ?? (() => new ConformanceBrain()))()
        if (made instanceof ConformanceBrain) made.clock = clock
        return made
      }
      const channel = {
        send: (data: Uint8Array): void => {
          const frame = codec.deserialize(data)
          for (const sent of this.#tap.fromBrain?.(frame) ?? [frame]) line.toKit(sent)
        },
        recv: () => this.#forBrain.take(),
      }
      const over = (): void => line.hangUp(1000)
      hostSession(channel, { brain, sessionId, identity: { agentId: 'agent_conformance' }, clock }).then(over, over)
      this.#tap.opened?.()
    }
  }

  async connect(): Promise<void> {
    this.#begin()
  }

  async sendPayload(payload: Uint8Array): Promise<void> {
    if (this.#forKit.ended !== null) throw this.#forKit.ended
    const frame = codec.deserialize(payload)
    for (const sent of this.#tap.fromKit?.(frame) ?? [frame]) this.#forBrain.put(bytes(sent))
  }

  recvPayload(): Promise<Uint8Array> {
    return this.#forKit.take()
  }

  async close(): Promise<void> {
    this.#end(1000, '', true)
  }

  #end(code: number, reason: string, here: boolean): void {
    if (this.#forKit.ended !== null) return
    this.closeCode = code
    this.#forKit.end(new ConnectionClosed({ code, reason, failure: null }, here))
    this.#forBrain.end(new Error('closed'))
  }
}

/** The way to a brain in memory. */
export function inMemory(under: BrainUnderTest = {}): ScenarioInternals & { readonly clock: FakeClock } {
  const clock = new FakeClock()
  const dial = (_url: string, sessionId: string, token: string | null): DirectConnection =>
    new MemoryConnection(under, sessionId, token, clock) as unknown as DirectConnection
  return { clock, dial }
}

/** Moves the time to the next timer whenever nothing else can happen, until the work is done. */
export async function playOut<T>(clock: FakeClock, work: Promise<T>): Promise<T> {
  let over = false
  const end = (): void => void (over = true)
  work.then(end, end)
  for (;;) {
    await rest(4)
    if (over) return work
    const due = clock.nextDue()
    if (due === null) throw new Error('the kit hangs: it waits, and no timer is set')
    clock.fireBy(due)
  }
}

/** Runs the suite against this brain. `tookMs` is the time that it would have taken. */
export async function suiteAgainst(
  under: BrainUnderTest, options: Partial<RunSuiteOptions> = {},
): Promise<{ report: Report; tookMs: number }> {
  const internals = inMemory(under)
  const report = await playOut(internals.clock, runSuiteWith('ws://memory', { privateKeyPem: KEYS.privatePem, ...options }, internals))
  return { report, tookMs: internals.clock.now() }
}

/** A driver on a call with this brain, and `play`, which moves the time until a step of it is done. */
export async function driverOf(under: BrainUnderTest = {}) {
  const internals = inMemory(under)
  const context = ScenarioContext.withInternals('ws://memory', { privateKeyPem: KEYS.privatePem }, internals)
  const play = <T>(work: Promise<T>): Promise<T> => playOut(internals.clock, work)
  onTestFinished(() => play(context.close()).catch(() => {}))
  return { driver: await play(context.connect()), clock: internals.clock, context, play }
}
