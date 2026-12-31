/**
 * Both ends of a call over a real relay: `serve` on one side, and Voqalize's side as a `Wire` with
 * the codec. Ports `e2e_cortex/conftest.py`.
 */
import { onTestFinished } from 'vitest'
import { serve, type Brain } from '../../src/index.ts'
import { serveSessions } from '../../src/hosting/serve.ts'
import type { Emitter, SessionAdapter } from '../../src/internal/runner.ts'
import { systemClock } from '../../src/internal/system-clock.ts'
import { Wire, type Frame } from '../../src/wire/index.ts'
import { FakeCortex } from '../fakes/cortex.ts'
import { captureLogs } from '../support/session.ts'
import { VoiceSide, watch } from '../support/net.ts'

export interface Call {
  readonly cortex: FakeCortex
  /** Voqalize's side. */
  readonly client: VoiceSide
  /** What became of `serve`. */
  readonly served: { readonly state: 'pending' | 'resolved' | 'rejected'; readonly error: unknown }
}

/** Starts a relay, an agent that serves on it, and one session. All of it ends with the test. */
export async function call(
  agent: { brain: () => Brain } | { adapter: (emitter: Emitter) => SessionAdapter },
  sessionId = 's1',
  agentId = 'welcome',
): Promise<Call> {
  const { stop: showLogs } = captureLogs()
  const cortex = await FakeCortex.start()
  const stop = new AbortController()
  const options = { apiKey: agentId, version: '1.0.0', cortexUrl: cortex.agentUrl(agentId), signal: stop.signal }
  const serving = 'brain' in agent
    ? serve(agent.brain, options)
    : serveSessions(() => agent.adapter, options, { clock: systemClock, random: Math.random })
  const served = watch(serving)
  const wire = new Wire({ url: cortex.pygatoUrl(sessionId, agentId) })
  onTestFinished(async () => {
    await wire.close()
    stop.abort()
    await serving
    await cortex.close()
    showLogs()
  })
  await wire.start()
  return { cortex, client: new VoiceSide(wire), served }
}

/** An adapter that hands every frame to `onFrame` and does nothing else. */
export const adapterOf = (onFrame: (frame: Frame) => Promise<void> | void): SessionAdapter => ({
  handleFrame: async (frame) => onFrame(frame),
  settleResponse: () => {},
  close: async () => {},
})
