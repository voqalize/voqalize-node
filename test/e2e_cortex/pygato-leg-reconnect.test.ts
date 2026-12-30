/**
 * The voice side drops with 4001 in the middle of a session and connects again. It does not send a
 * second `SessionStartFrame`: that would trample the session, which has lived on at the agent.
 * Ports `e2e_cortex/test_e2e_pygato_leg_reconnect.py`.
 */
import { expect, test } from 'vitest'
import { SessionStartFrame, UserMessageFrame } from '../../src/wire/index.ts'
import { until } from '../support/net.ts'
import { adapterOf, call } from './setup.ts'

test('the voice leg connects again and does not send the start again', async () => {
  const seen: string[] = []
  const { cortex, client } = await call({ adapter: () => adapterOf((frame) => void seen.push(frame.frame)) })
  await client.send(new SessionStartFrame({ turnId: 1n, sessionId: 's1', init: { k: 'v' } }))
  await until(() => seen.length === 1)

  await cortex.killPygatoLeg('s1', 4001)

  // Sent on the new connection: all that a start sent again would have come before.
  await client.send(new UserMessageFrame({ turnId: 2n, text: 'still here' }))
  await until(() => seen.includes('UserMessageFrame'))
  expect(seen).toEqual(['SessionStartFrame', 'UserMessageFrame'])
})
