/**
 * One session without a socket. `openAdapter` drives a brain through its adapter, as Python's
 * `_adapter_for`; `openCall` puts the runner in front of it, with a Voqalize that the test plays.
 */
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import type { Brain } from '../../src/brain.ts'
import { BrainAdapter } from '../../src/internal/brain-adapter.ts'
import type { CallContext } from '../../src/internal/context.ts'
import { SessionRunner } from '../../src/internal/runner.ts'
import {
  SessionStartFrame,
  SpeechChunkFrame,
  type Frame,
} from '../../src/wire/frames.ts'
import { Capability } from '../../src/wire/vocabulary.ts'

export const CONTEXT: CallContext = { sessionId: 's', agentId: 'agent', turnId: null, turn: null }

/** Three rounds of the event loop: enough for a turn to start and for all its promises to go on. */
export async function rest(): Promise<void> {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve))
}

export const names = (frames: readonly Frame[]): string[] => frames.map((f) => f.frame)
export const textOf = (frames: readonly Frame[]): string =>
  frames.map((f) => (f.frame === 'SpeechChunkFrame' ? f.text : '')).join('')
export const ofKind = <K extends Frame['frame']>(frames: readonly Frame[], kind: K): Extract<Frame, { frame: K }>[] =>
  frames.filter((f): f is Extract<Frame, { frame: K }> => f.frame === kind)

export const startFrame = (fields: ConstructorParameters<typeof SessionStartFrame>[0] = {}): SessionStartFrame =>
  new SessionStartFrame({ sessionId: 's', turnId: 1n, initJson: '{}', capabilities: new Set(Object.values(Capability)), ...fields })

/** Moves the time, and lets the session rest at each timer on the way. */
export async function advance(clock: FakeClock, ms: number): Promise<void> {
  const until = clock.now() + ms
  for (let due = clock.nextDue(); due !== null && due <= until; due = clock.nextDue()) {
    clock.moveTo(due)
    clock.fireNext()
    await rest()
  }
  clock.moveTo(until)
  await rest()
}

/** A brain behind its adapter. `accept` decides what the outbound queue takes. */
export function openAdapter(brain: Brain, options: { accept?: (frame: Frame) => boolean } = {}) {
  const clock = new FakeClock()
  const frames: Frame[] = []
  const takenBack: ReadonlySet<bigint>[] = []
  const adapter = new BrainAdapter({
    brain,
    context: CONTEXT,
    clock,
    emitter: {
      send(frame) {
        if (options.accept?.(frame) === false) return false
        frames.push(frame)
        return true
      },
      removeChunks(ids) {
        takenBack.push(ids)
        return []
      },
    },
  })
  return { adapter, frames, takenBack, clock, advance: (ms: number) => advance(clock, ms) }
}

/** The same, after its `SessionStartFrame`. */
export async function started(brain: Brain, options: Parameters<typeof openAdapter>[1] = {}) {
  const open = openAdapter(brain, options)
  await open.adapter.handleFrame(startFrame())
  await rest()
  return open
}

/**
 * A whole call without a socket: runner and adapter. While `reading` is true every frame leaves the
 * queue at once and `onFrame` sees it; set it to false to let them wait, and `read()` to go on.
 */
export function openCall(brain: Brain, options: { bulkMax?: number; onFrame?: (frame: Frame) => void } = {}) {
  const clock = new FakeClock()
  const frames: Frame[] = []
  const closed: SessionRunner[] = []
  const call = {
    clock,
    frames,
    closed,
    reading: true,
    advance: (ms: number) => advance(clock, ms),
    read(): void {
      call.reading = true
      for (let frame = runner.popOut(); frame !== null; frame = runner.popOut()) {
        frames.push(frame)
        options.onFrame?.(frame)
      }
    },
    runner: undefined as unknown as SessionRunner,
    async receive(...arrived: Frame[]): Promise<void> {
      for (const frame of arrived) runner.enqueueInbound(frame)
      await rest()
    },
  }
  const runner = new SessionRunner({
    factory: (emitter) => new BrainAdapter({ brain, emitter, context: CONTEXT, clock }),
    host: {
      signalReady: () => {
        if (call.reading) call.read()
      },
      closeSession: (r) => void closed.push(r),
    },
    context: CONTEXT,
    clock,
    bulkMax: options.bulkMax,
  })
  call.runner = runner
  runner.start()
  return call
}

export { SpeechChunkFrame }
