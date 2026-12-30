/**
 * Python's `cortex/test_agent_outbound_drop.py`: an adapter that sends more than its queue holds loses
 * the newest, is told so once, and goes on.
 */
import { expect, test } from 'vitest'
import type { Emitter } from '../../src/internal/runner.ts'
import { ErrorFrame, SpeechChunkFrame, UserMessageFrame, type Frame } from '../../src/wire/frames.ts'
import { openCall, startAgent, startCortex, TestAdapter } from '../support/agent.ts'
import { until } from '../support/net.ts'

const QUEUE_MAX = 4
const FLOOD = 64

test('outbound overflow delivers error frame', async () => {
  const errors: ErrorFrame[] = []
  const taken: boolean[] = []
  class Flooder extends TestAdapter {
    readonly #emitter: Emitter
    constructor(emitter: Emitter) {
      super()
      this.#emitter = emitter
    }
    async handleFrame(frame: Frame): Promise<void> {
      if (frame instanceof ErrorFrame) errors.push(frame)
      if (!(frame instanceof UserMessageFrame)) return
      const n = frame.turnId === 2n ? FLOOD : 1
      for (let i = 0; i < n; i++) taken.push(this.#emitter.send(new SpeechChunkFrame({ speechId: 1n, text: `chunk-${i}` })))
    }
  }
  const cortex = await startCortex()
  startAgent(cortex, { factory: (emitter) => new Flooder(emitter) }, { queueSize: QUEUE_MAX })
  const { voice } = await openCall(cortex, 's1')
  await voice.send(new UserMessageFrame({ turnId: 2n, text: 'go' }))
  await until(() => errors.length > 0)
  expect(errors.map((e) => [e.fatal, e.message.includes('outbound queue full')])).toEqual([[false, true]])
  expect(taken.filter(Boolean)).toHaveLength(QUEUE_MAX)
  const frames = await voice.collectUntil((f) => f.length === QUEUE_MAX)
  expect(frames.map((f) => (f.frame === 'SpeechChunkFrame' ? f.text : ''))).toEqual(['chunk-0', 'chunk-1', 'chunk-2', 'chunk-3'])
  // The session goes on.
  await voice.send(new UserMessageFrame({ turnId: 3n, text: 'again' }))
  await voice.collectUntil((f) => f.length === 1)
  expect(errors).toHaveLength(1)
})
