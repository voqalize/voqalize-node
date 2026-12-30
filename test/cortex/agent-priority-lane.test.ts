/**
 * Python's `cortex/test_agent_priority_lane.py`: with 16 slow turns waiting, one interruption cuts them
 * all at once. Python gives it 5 s; here no time passes at all.
 */
import { expect, test } from 'vitest'
import { Brain, type Session, type Speaking, type Turn, type UserMessage } from '../../src/index.ts'
import { InterruptionFrame, UserMessageFrame } from '../../src/wire/frames.ts'
import { openCall, startAgent, startCortex } from '../support/agent.ts'
import { until } from '../support/net.ts'

test('interruption preempts backlog', async () => {
  const timeline: string[] = []
  class Slow extends Brain {
    override async *onUserMessage(_session: Session, msg: UserMessage, turn: Turn): Speaking {
      timeline.push(`start:${msg.text}`)
      // It ends only when it is cut: a turn takes longer than this test.
      await new Promise((resolve) => turn.signal.addEventListener('abort', resolve))
      timeline.push(`cancelled:${msg.text}`)
    }
  }
  const cortex = await startCortex()
  const { clock } = startAgent(cortex, { brain: () => new Slow() })
  const { voice } = await openCall(cortex, 's1')
  for (let i = 0; i < 16; i++) await voice.send(new UserMessageFrame({ turnId: BigInt(2 + i), text: `hi-${i}` }))
  await until(() => timeline.length > 0)
  expect(timeline[0]).toBe('start:hi-0')
  await voice.send(new InterruptionFrame({ throughTurn: 17n }))
  await until(() => timeline.includes('cancelled:hi-0'))
  expect(clock.now()).toBe(0)
  const started = timeline.filter((entry) => entry.startsWith('start:')).length
  await until(() => timeline.length === 2 * started)
})
