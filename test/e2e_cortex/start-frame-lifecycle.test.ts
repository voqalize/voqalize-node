/**
 * The session id and what the page sent along survive the shared connection as they are.
 * Ports `e2e_cortex/test_e2e_start_frame_lifecycle.py`.
 */
import { expect, test } from 'vitest'
import { SessionStartFrame } from '../../src/wire/index.ts'
import { until } from '../support/net.ts'
import { adapterOf, call } from './setup.ts'

test('the start frame carries the session id and init', async () => {
  const seen: SessionStartFrame[] = []
  const { client } = await call({
    adapter: () => adapterOf((frame) => void (frame.frame === 'SessionStartFrame' && seen.push(frame))),
  })
  await client.send(new SessionStartFrame({ turnId: 1n, sessionId: 's1', init: { greeting: 'hi' } }))
  await until(() => seen.length > 0)
  expect(seen[0]).toMatchObject({ sessionId: 's1', init: { greeting: 'hi' } })
})
