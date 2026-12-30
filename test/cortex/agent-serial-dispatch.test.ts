/** Python's `cortex/test_agent_serial_dispatch.py`: an adapter gets one frame at a time, in order. */
import { expect, test } from 'vitest'
import { UserMessageFrame, type Frame } from '../../src/wire/frames.ts'
import { openCall, startAgent, startCortex, TestAdapter } from '../support/agent.ts'
import { quiet, until } from '../support/net.ts'

test('two data frames serial dispatch', async () => {
  const arrivals: string[] = []
  const canFinish = Promise.withResolvers<void>()
  class Slow extends TestAdapter {
    async handleFrame(frame: Frame): Promise<void> {
      if (!(frame instanceof UserMessageFrame)) return
      arrivals.push(`start:${frame.text}`)
      if (frame.text === 'first') await canFinish.promise
      arrivals.push(`end:${frame.text}`)
    }
  }
  const cortex = await startCortex()
  startAgent(cortex, { factory: () => new Slow() })
  const { voice } = await openCall(cortex, 's1')
  await voice.send(new UserMessageFrame({ turnId: 2n, text: 'first' }))
  await voice.send(new UserMessageFrame({ turnId: 3n, text: 'second' }))
  await until(() => arrivals.length > 0)
  await quiet()
  expect(arrivals).toEqual(['start:first'])
  canFinish.resolve()
  await until(() => arrivals.length === 4)
  expect(arrivals).toEqual(['start:first', 'end:first', 'start:second', 'end:second'])
})
