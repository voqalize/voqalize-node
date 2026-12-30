/**
 * The agent's connection survives a close that passes: it connects again, and `serve` goes on.
 * Ports `e2e_cortex/test_e2e_agent_leg_reconnect.py`.
 */
import { expect, test } from 'vitest'
import { SessionStartFrame } from '../../src/wire/index.ts'
import { until } from '../support/net.ts'
import { adapterOf, call } from './setup.ts'

test('a transient close of the agent leg does not end serve', async () => {
  let starts = 0
  const { cortex, client, served } = await call({
    adapter: () => adapterOf((frame) => void (frame.frame === 'SessionStartFrame' && starts++)),
  })
  await client.send(new SessionStartFrame({ turnId: 1n, sessionId: 's1' }))
  await until(() => starts === 1)

  await cortex.killAgentLeg('welcome', 4001)

  // Python waits 0.3 s and looks. This waits for the thing itself: a second connection that serves.
  await until(() => cortex.agentRequests.length === 2 && cortex.agentConnected('welcome'))
  expect(served.state).toBe('pending')
  await client.send(new SessionStartFrame({ turnId: 1n, sessionId: 's1' }))
  await until(() => starts === 2)
})
