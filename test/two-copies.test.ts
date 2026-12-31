/** Two copies of the package in one process, as npm may install them. */
import { expect, test, vi } from 'vitest'
import { z } from 'zod'

test('one copy of the package sees the call that another copy runs', async () => {
  const one = await import('../src/internal/context.ts')
  vi.resetModules()
  const two = await import('../src/internal/context.ts')
  expect(two.runInCall).not.toBe(one.runInCall)
  const context = one.newCall('s', null)
  expect(two.runInCall(context, () => one.currentCall())).toBe(context)
  expect(one.currentCall()).toBeNull()
})

test('an app event declared with one copy is read by another', async () => {
  const one = await import('../src/index.ts')
  vi.resetModules()
  const two = await import('../src/index.ts')
  expect(two.defineEvent).not.toBe(one.defineEvent)
  const events = new two.AppEvents(one.defineEvent('rows', z.object({ count: z.number() })))
  const parse = (event: string) => events.parse({ type: one.RTVIType.UI_EVENT, data: { event, payload: { count: 2 } }, id: null })
  expect(parse('rows')).toMatchObject({ event: 'rows', payload: { count: 2 } })
  expect(parse('others')).toBeNull()
})
