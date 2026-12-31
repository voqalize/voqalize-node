/** An agent on the test relay, and the voice side of its sessions. */
import { onTestFinished } from 'vitest'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import type { Brain } from '../../src/brain.ts'
import type { ServeOptions } from '../../src/hosting/options.ts'
import { serveSessions, serveWith } from '../../src/hosting/serve.ts'
import { SessionRunner, type SessionFactory } from '../../src/internal/runner.ts'
import { SessionStartFrame, type Frame } from '../../src/wire/frames.ts'
import { Wire } from '../../src/wire/transport.ts'
import type { Capability } from '../../src/wire/vocabulary.ts'
import { FakeCortex } from '../fakes/cortex.ts'
import { advance, round, VoiceSide, watch } from './net.ts'

const AGENT = 'welcome'

/** Python's `SessionAdapter` with only what a test needs. */
export abstract class TestAdapter {
  abstract handleFrame(frame: Frame): Promise<void>
  settleResponse(): void {}
  async close(): Promise<void> {}
}

export async function startCortex(): Promise<FakeCortex> {
  const cortex = await FakeCortex.start()
  onTestFinished(() => cortex.close())
  return cortex
}

/**
 * A writer that goes round without ever waiting stops the whole process, the test's own time limit
 * included. It asks a session whether it has something to send, so that is where it is stopped.
 */
function failWhenSpinning(): void {
  const { prototype } = SessionRunner
  const outEmpty = Object.getOwnPropertyDescriptor(prototype, 'outEmpty')!
  let asked = 0
  const get = function (this: SessionRunner): boolean {
    if (asked++ === 0) setImmediate(() => (asked = 0))
    if (asked > 100_000) throw new Error('the writer of serve spins')
    return outEmpty.get!.call(this) as boolean
  }
  Object.defineProperty(prototype, 'outEmpty', { ...outEmpty, get })
  onTestFinished(() => void Object.defineProperty(prototype, 'outEmpty', outEmpty))
}

/** Runs `serve` with a brain, or with a factory of adapters, until the test ends. */
export function startAgent(
  cortex: FakeCortex,
  how: { brain: () => Brain } | { factory: SessionFactory },
  extra: Partial<Pick<ServeOptions, 'queueSize' | 'signal' | 'cortexUrl'>> = {},
) {
  failWhenSpinning()
  const stopping = new AbortController()
  const clock = new FakeClock()
  const signal = extra.signal ? AbortSignal.any([extra.signal, stopping.signal]) : stopping.signal
  const options: ServeOptions = { apiKey: AGENT, version: '1.0.0', cortexUrl: cortex.agentUrl(AGENT), ...extra, signal }
  const internals = { clock, random: () => 0.5 }
  const run = 'brain' in how ? serveWith(how.brain, options, internals) : serveSessions(() => how.factory, options, internals)
  const over = watch(run)
  onTestFinished(async () => {
    stopping.abort()
    // What is left of a session may wait for its time limit.
    while (over.state === 'pending') {
      await advance(clock, 1_000)
      await round()
    }
  })
  return { run, over, clock, stop: () => stopping.abort() }
}

/** The voice side of one session, with its first frame sent. */
export async function openCall(cortex: FakeCortex, sessionId: string, init?: Record<string, unknown>, capabilities?: ReadonlySet<Capability>) {
  const wire = new Wire({ url: cortex.pygatoUrl(sessionId, AGENT) })
  onTestFinished(() => wire.close())
  await wire.start()
  const voice = new VoiceSide(wire)
  await voice.send(new SessionStartFrame({ turnId: 1n, sessionId, init, capabilities }))
  return { voice, wire }
}

/** Waits like `until` while time passes, 50 ms in each round of the event loop. */
export async function untilTime(clock: FakeClock, done: () => boolean): Promise<void> {
  while (!done()) {
    await advance(clock, 50)
    await round()
  }
}
