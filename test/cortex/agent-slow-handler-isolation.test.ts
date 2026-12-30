/**
 * Python's `cortex/test_agent_slow_handler_isolation.py`: a session that is stuck and flooded is told
 * that its queue is full, holds up nobody else, and goes on afterwards with every turn it was given.
 */
import { expect, test } from 'vitest'
import { ErrorFrame, RTVIFrame, UserMessageFrame, type Frame } from '../../src/wire/frames.ts'
import { openCall, startAgent, startCortex, TestAdapter } from '../support/agent.ts'
import { until } from '../support/net.ts'

const INBOUND_MAX = 4
const FLOOD = INBOUND_MAX + 8

test('slow handler does not block other sessions', async () => {
  const made: Recorder[] = []
  class Recorder extends TestAdapter {
    tag: string | null = null
    readonly processed: string[] = []
    readonly errors: ErrorFrame[] = []
    apps = 0
    readonly gate = Promise.withResolvers<void>()
    constructor() {
      super()
      made.push(this)
    }
    async handleFrame(frame: Frame): Promise<void> {
      if (frame instanceof RTVIFrame) this.apps++
      if (frame instanceof ErrorFrame) this.errors.push(frame)
      if (!(frame instanceof UserMessageFrame)) return
      this.tag ??= frame.text.split(':')[0]!
      if (this.tag === 'A') await this.gate.promise
      this.processed.push(frame.text)
    }
  }
  const cortex = await startCortex()
  startAgent(cortex, { factory: () => new Recorder() }, { queueSize: INBOUND_MAX })
  const { voice: a } = await openCall(cortex, 'sA')
  const { voice: b } = await openCall(cortex, 'sB')
  await until(() => made.length === 2)
  await a.send(new UserMessageFrame({ turnId: 2n, text: 'A:t0' }))
  await until(() => made.some((r) => r.tag === 'A'))
  await a.send(new UserMessageFrame({ turnId: 3n, text: 'A:t1' }))
  for (let i = 0; i < FLOOD; i++) await a.send(new RTVIFrame({ type: 'ui-event', data: { t: 'scroll', d: { i } } }))
  await b.send(new UserMessageFrame({ turnId: 2n, text: 'B:t0' }))

  const recA = made.find((r) => r.tag === 'A')!
  const recB = made.find((r) => r !== recA)!
  await until(() => recB.processed.includes('B:t0'))
  await until(() => recA.errors.length > 0)
  expect(recA.processed).toEqual([])

  recA.gate.resolve()
  await until(() => recA.processed.length === 2)
  expect(recA.processed).toEqual(['A:t0', 'A:t1'])
  expect(recA.apps).toBeLessThan(FLOOD)
  expect(recA.errors.map((e) => [e.fatal, e.message.includes('inbound queue full')])).toEqual([[false, true]])
  expect(recB.errors).toEqual([])
})
