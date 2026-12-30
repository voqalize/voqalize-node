/** Calls the brain for what arrives, and puts on the wire what it yields. One per session. */
import type { Brain } from '../brain.ts'
import type { Frame, ResponseFrame } from '../wire/frames.ts'
import type { Clock } from './clock.ts'
import type { CallContext } from './context.ts'
import { notImplemented } from './not-implemented.ts'
import type { Emitter, SessionAdapter } from './runner.ts'

/** How long closing waits for callbacks that still run, before it logs them and goes on. */
export const CLOSE_TIMEOUT_MS = 5_000
/** How long after a cut a turn may still run before a warning says that it ignores its signal. */
export const STUCK_TURN_MS = 2_000

export class BrainAdapter implements SessionAdapter {
  constructor(_options: {
    readonly brain: Brain
    readonly emitter: Emitter
    readonly context: CallContext
    readonly clock: Clock
  }) {
    notImplemented('BrainAdapter', 1)
  }

  handleFrame(_frame: Frame): Promise<void> {
    return notImplemented('BrainAdapter.handleFrame', 1)
  }

  settleResponse(_frame: ResponseFrame): void {
    notImplemented('BrainAdapter.settleResponse', 1)
  }

  close(): Promise<void> {
    return notImplemented('BrainAdapter.close', 1)
  }
}
