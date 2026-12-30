/**
 * Python's `cortex/test_agent_endframe_teardown.py`: an EndFrame reaches the adapter, the session is
 * taken down, and its name is free again. Python looks at the agent's map; here a frame for a session
 * that has ended is dropped with a warning, and a new start makes a new adapter.
 */
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type Session, type Speaking } from '../../src/index.ts'
import { EndFrame, RTVIFrame, SessionStartFrame, UserMessageFrame, type Frame } from '../../src/wire/frames.ts'
import { openCall, startAgent, startCortex, TestAdapter } from '../support/agent.ts'
import { until } from '../support/net.ts'
import { captureLogs } from '../support/session.ts'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => void (logs = captureLogs()))
afterEach(() => logs.stop())

test('endframe tears down session cleanly', async () => {
  const made: Recorder[] = []
  class Recorder extends TestAdapter {
    readonly seen: string[] = []
    closed = false
    constructor() {
      super()
      made.push(this)
    }
    async handleFrame(frame: Frame): Promise<void> {
      this.seen.push(frame.frame)
    }
    override async close(): Promise<void> {
      this.closed = true
    }
  }
  const cortex = await startCortex()
  startAgent(cortex, { factory: () => new Recorder() })
  const { voice } = await openCall(cortex, 's1')
  await voice.send(new UserMessageFrame({ turnId: 2n, text: 'hi' }))
  await voice.send(new EndFrame())
  await until(() => made[0]?.closed === true)
  expect(made[0]!.seen).toEqual(['SessionStartFrame', 'UserMessageFrame', 'EndFrame'])

  await voice.send(new UserMessageFrame({ turnId: 3n, text: 'too late' }))
  await until(() => logs.lines.some((line) => line.message.includes('dropping UserMessageFrame for unknown session')))
  await voice.send(new SessionStartFrame({ turnId: 1n, sessionId: 's1' }))
  await until(() => made.length === 2)
  expect(made[0]!.seen).toHaveLength(3)
})

test('what a session sends in its onSessionEnd still goes out', async () => {
  class Polite extends Brain {
    override async *onUserMessage(): Speaking {
      yield new SpeechStart()
      yield new SpeechChunk('x')
      yield new SpeechEnd()
    }
    override onSessionEnd(session: Session): void {
      for (let n = 0; n < 5; n++) session.sendRtvi('server-message', { n })
    }
  }
  const cortex = await startCortex()
  startAgent(cortex, { brain: () => new Polite() })
  const { voice } = await openCall(cortex, 's1')
  await voice.send(new EndFrame())
  const frames = await voice.collectUntil((f) => f.length === 5)
  expect(frames.every((f) => f instanceof RTVIFrame)).toBe(true)
})
