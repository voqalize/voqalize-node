/** Python's `cortex/test_agent_interruption_preempts_worker.py`: an interruption cuts the turn that runs. */
import { expect, test } from 'vitest'
import { Brain, type Session, type Speaking, type Turn, type UserMessage } from '../../src/index.ts'
import { InterruptionFrame, UserMessageFrame } from '../../src/wire/frames.ts'
import { openCall, startAgent, startCortex } from '../support/agent.ts'
import { until } from '../support/net.ts'

test('interruption cancels in flight turn', async () => {
  const timeline: string[] = []
  class Blocking extends Brain {
    override async *onUserMessage(_session: Session, msg: UserMessage, turn: Turn): Speaking {
      timeline.push(`start:${msg.text}`)
      await new Promise((resolve) => turn.signal.addEventListener('abort', resolve))
      timeline.push(`cancelled:${msg.text}`)
    }
  }
  const cortex = await startCortex()
  startAgent(cortex, { brain: () => new Blocking() })
  const { voice } = await openCall(cortex, 's1')
  await voice.send(new UserMessageFrame({ turnId: 2n, text: 'hi' }))
  await until(() => timeline.length > 0)
  expect(timeline).toEqual(['start:hi'])
  await voice.send(new InterruptionFrame({ throughTurn: 2n }))
  await until(() => timeline.includes('cancelled:hi'))
})
