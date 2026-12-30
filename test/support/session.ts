/** A `SessionCore` without a socket: what it sends is kept, and time moves by hand. */
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import type { CallContext } from '../../src/internal/context.ts'
import { setLogSink, type LogRecord } from '../../src/internal/logger.ts'
import { SessionCore } from '../../src/internal/session-core.ts'
import { SessionStartFrame, type Frame } from '../../src/wire/frames.ts'
import { Capability } from '../../src/wire/vocabulary.ts'

export const EVERYTHING = Object.values(Capability)

/** Lets every promise that can go on do so. */
export const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

export function openSession(capabilities: Iterable<Capability> = EVERYTHING, sessionId = 's') {
  const clock = new FakeClock()
  const sent: Frame[] = []
  const session = new SessionCore({
    start: new SessionStartFrame({ sessionId, turnId: 1n, initJson: '{}', capabilities: new Set(capabilities) }),
    agentId: null,
    emitter: { send: (frame) => sent.push(frame) > 0, removeChunks: () => [] },
    clock,
  })
  const advance = async (ms: number): Promise<void> => {
    const until = clock.now() + ms
    for (let due = clock.nextDue(); due !== null && due <= until; due = clock.nextDue()) {
      clock.moveTo(due)
      clock.fireNext()
      await settled()
    }
    clock.moveTo(until)
    await settled()
  }
  return { session, sent, clock, advance }
}

export const inTurn = (turnId: number | null): CallContext => ({ sessionId: 's', agentId: null, turnId, turn: null })

/** Collects the SDK's log lines until `stop` is called. */
export function captureLogs(): { readonly lines: LogRecord[]; readonly stop: () => void } {
  const lines: LogRecord[] = []
  setLogSink((record) => void lines.push(record))
  return { lines, stop: () => setLogSink(null) }
}
