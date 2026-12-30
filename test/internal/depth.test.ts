/** Values with thousands of levels, in the two places that walk through declared fields. */
import { afterEach, beforeEach, expect, test } from 'vitest'
import { z } from 'zod'
import { AppEvents, defineAction, defineEvent, RTVIType } from '../../src/index.ts'
import { tooDeepField } from '../../src/internal/standard-schema.ts'
import { MalformedFrameError } from '../../src/wire/index.ts'
import { captureLogs } from '../support/session.ts'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => void (logs = captureLogs()))
afterEach(() => logs.stop())

function nested(levels: number): unknown {
  let value: unknown = 'secret'
  for (let i = 0; i < levels; i++) value = { next: value }
  return value
}

test.each([['any value', z.unknown()], ['a schema that names itself', z.json()]])('an action with a deep field throws and names the field: %s', (_name, schema) => {
  const Show = defineAction('show', z.object({ title: z.string(), tree: schema }))
  expect(() => Show({ title: 't', tree: nested(50_000) as never })).toThrow(new MalformedFrameError("show: 'tree' is nested too deeply"))
  expect(Show({ title: 't', tree: nested(50) as never }).payload['tree']).toEqual(nested(50))
})

test('an app event with a deep field is dropped, and the log names the field', () => {
  const events = new AppEvents(defineEvent('moved', z.object({ title: z.string(), tree: z.json() })))
  const event = (levels: number) => ({ type: RTVIType.UI_EVENT, data: { event: 'moved', payload: { title: 't', tree: nested(levels) } }, id: null })
  expect(events.parse(event(50_000))).toBeNull()
  expect(logs.lines[0]).toMatchObject({ level: 'ERROR', message: "app event 'moved' is dropped: 'tree' is nested too deeply", error: undefined })
  expect(events.parse(event(50))).toMatchObject({ event: 'moved' })
})

test('the deepest field is found without a stack, also in a value that holds itself', () => {
  const ring: Record<string, unknown> = {}
  ring['self'] = ring
  const used = new RangeError('Maximum call stack size exceeded')
  expect(tooDeepField(used, { a: 1, ring, deep: nested(50_000), b: [[]] })).toBe('deep')
})

test('other errors stay what they are', () => {
  const fields = { deep: nested(50_000) }
  expect(tooDeepField(new RangeError('out of range'), fields)).toBeNull()
  expect(tooDeepField(new Error('Maximum call stack size exceeded'), fields)).toBeNull()
  const Slow = defineAction('slow', z.object({ a: z.string().refine(async () => true) }))
  expect(() => Slow({ a: 'x' })).toThrow(/asynchronously/)
})
