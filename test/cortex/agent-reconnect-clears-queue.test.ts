/**
 * Python's `cortex/test_agent_reconnect_clears_queue.py`: when the connection drops, every session ends,
 * and a new start of the same session gets a new adapter.
 *
 * Python cancels the adapter's `handle_frame` that runs. JavaScript cannot stop it: the adapter's
 * `close()` is what tells it.
 */
import { expect, test } from 'vitest'
import { SessionStartFrame, UserMessageFrame, type Frame } from '../../src/wire/frames.ts'
import { openCall, startAgent, startCortex, TestAdapter, untilTime } from '../support/agent.ts'
import { until } from '../support/net.ts'

test('reconnect drops active sessions and new start spins fresh adapter', async () => {
  const timeline: string[] = []
  let made = 0
  class Probe extends TestAdapter {
    readonly #mine = ++made
    async handleFrame(frame: Frame): Promise<void> {
      if (frame instanceof SessionStartFrame) timeline.push(`start#${this.#mine}:${(frame.init as { which: string }).which}`)
      if (!(frame instanceof UserMessageFrame)) return
      timeline.push(`data#${this.#mine}:start:${frame.turnId}`)
      await new Promise(() => {})
    }
    override async close(): Promise<void> {
      timeline.push(`close#${this.#mine}`)
    }
  }
  const cortex = await startCortex()
  const { clock, over } = startAgent(cortex, { factory: () => new Probe() })
  const { voice } = await openCall(cortex, 's1', { which: 'first' })
  await voice.send(new UserMessageFrame({ turnId: 2n, text: 'hi' }))
  await voice.send(new UserMessageFrame({ turnId: 3n, text: 'queued' }))
  await until(() => timeline.includes('data#1:start:2'))

  await cortex.killAgentLeg('welcome', 4001)
  await untilTime(clock, () => timeline.includes('close#1') && cortex.agentConnected('welcome'))
  await voice.send(new SessionStartFrame({ turnId: 1n, sessionId: 's1', init: { which: 'second' } }))
  await until(() => timeline.includes('start#2:second'))
  expect(timeline).toEqual(['start#1:first', 'data#1:start:2', 'close#1', 'start#2:second'])
  expect(over.state).toBe('pending')
})
