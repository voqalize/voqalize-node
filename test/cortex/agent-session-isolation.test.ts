/** Python's `cortex/test_agent_session_isolation.py`: two calls on one connection, each with its own brain. */
import { expect, test } from 'vitest'
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type Session, type Speaking, type UserMessage } from '../../src/index.ts'
import { UserMessageFrame } from '../../src/wire/frames.ts'
import { openCall, startAgent, startCortex } from '../support/agent.ts'

test('two sessions are isolated', async () => {
  const made: Echo[] = []
  class Echo extends Brain {
    readonly seen: string[] = []
    constructor() {
      super()
      made.push(this)
    }
    override async *onUserMessage(_session: Session, msg: UserMessage): Speaking {
      this.seen.push(msg.text)
      yield new SpeechStart()
      yield new SpeechChunk(`echo:${msg.text}`)
      yield new SpeechEnd()
    }
  }
  const cortex = await startCortex()
  startAgent(cortex, { brain: () => new Echo() })
  const a = await openCall(cortex, 'sA')
  const b = await openCall(cortex, 'sB')
  await a.voice.send(new UserMessageFrame({ turnId: 2n, text: 'hello-A' }))
  await b.voice.send(new UserMessageFrame({ turnId: 2n, text: 'hello-B' }))
  expect(await a.voice.textContaining('')).toBe('echo:hello-A')
  expect(await b.voice.textContaining('')).toBe('echo:hello-B')
  expect(made.map((brain) => brain.seen).sort()).toEqual([['hello-A'], ['hello-B']])
})
