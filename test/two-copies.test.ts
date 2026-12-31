/** Two copies of the package in one process, as npm may install them. */
import { expect, test, vi } from 'vitest'

test('one copy of the package sees the call that another copy runs', async () => {
  const one = await import('../src/internal/context.ts')
  vi.resetModules()
  const two = await import('../src/internal/context.ts')
  expect(two.runInCall).not.toBe(one.runInCall)
  const context = { sessionId: 's', agentId: null, turnId: null, turn: null }
  expect(two.runInCall(context, () => one.currentCall())).toBe(context)
  expect(one.currentCall()).toBeNull()
})
