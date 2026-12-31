/** Python's `cortex/test_agent_factory_crash_surfaces.py`: a brain that cannot be made ends `serve` with its error. */
import { expect, test } from 'vitest'
import type { Brain } from '../../src/index.ts'
import { openCall, startAgent, startCortex } from '../support/agent.ts'

class Boom extends Error {}
const broken = (): never => {
  throw new Boom('factory blew up')
}

test('factory crash raises out of run', async () => {
  const cortex = await startCortex()
  const { run } = startAgent(cortex, { factory: broken })
  await openCall(cortex, 's1')
  await expect(run).rejects.toThrow(Boom)
})

test('a brain factory that throws, or gives no brain, raises out of serve', async () => {
  for (const [brain, message] of [[broken, 'factory blew up'], [() => undefined as unknown as Brain, 'returns a new Brain']] as const) {
    const cortex = await startCortex()
    const { run } = startAgent(cortex, { brain })
    await openCall(cortex, 's1')
    await expect(run).rejects.toThrow(message)
  }
})
