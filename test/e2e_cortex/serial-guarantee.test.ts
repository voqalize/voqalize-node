/**
 * Ten user messages at once: the adapter gets one frame at a time, and the next only when it is done
 * with the last. Ports `e2e_cortex/test_e2e_serial_guarantee.py`.
 */
import { expect, test } from 'vitest'
import { SessionStartFrame, UserMessageFrame } from '../../src/wire/index.ts'
import { round, until } from '../support/net.ts'
import { adapterOf, call } from './setup.ts'

test('a burst is handled one frame after another', async () => {
  const timeline: string[] = []
  const { client } = await call({
    adapter: () => adapterOf(async (frame) => {
      if (frame.frame !== 'UserMessageFrame') return
      timeline.push(`start ${frame.turnId}`)
      for (let i = 0; i < 5; i++) await round() // time enough for the next one to overtake
      timeline.push(`end ${frame.turnId}`)
    }),
  })
  await client.send(new SessionStartFrame({ turnId: 1n, sessionId: 's1' }))
  for (let i = 0; i < 10; i++) await client.send(new UserMessageFrame({ turnId: BigInt(2 + i), text: `msg-${i}` }))

  await until(() => timeline.length === 20)
  expect(timeline).toEqual(Array.from({ length: 10 }, (_, i) => [`start ${2 + i}`, `end ${2 + i}`]).flat())
})
