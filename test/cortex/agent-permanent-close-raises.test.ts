/** Python's `cortex/test_agent_permanent_close_raises.py`: a close with code 4000 ends `serve` with its error. */
import { expect, test } from 'vitest'
import { PermanentClose } from '../../src/wire/errors.ts'
import type { Frame } from '../../src/wire/frames.ts'
import { startAgent, startCortex, TestAdapter } from '../support/agent.ts'
import { until } from '../support/net.ts'

test('close 4000 raises permanent', async () => {
  class Quiet extends TestAdapter {
    async handleFrame(_frame: Frame): Promise<void> {}
  }
  const cortex = await startCortex()
  const { run, clock } = startAgent(cortex, { factory: () => new Quiet() })
  await until(() => cortex.agentConnected('welcome'))
  await cortex.killAgentLeg('welcome', 4000)
  await expect(run).rejects.toThrow(PermanentClose)
  expect(cortex.agentRequests).toHaveLength(1)
  expect(clock.nextDue()).toBeNull()
})
