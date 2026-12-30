/** `AppEvents.parse` against what Python's strict models make of the same 3,000 messages. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { z } from 'zod'
import { REPO_ROOT } from '../parity/runners/bench.ts'
import { AppEvents, defineEvent, RTVIType } from '../src/index.ts'
import { readJson } from '../src/wire/json.ts'
import { captureLogs } from './support/session.ts'

// The models of parity/python/app_events_gen.py, which writes the file. It has not run when the file is missing.
const Inner = z.object({ x: z.int() })
const event = <T extends z.ZodType>(name: string, v: T) => defineEvent(name, z.object({ v }))
const EVENTS = new AppEvents(
  event('e_str', z.string()),
  event('e_int', z.int()),
  event('e_float', z.number()),
  event('e_bool', z.boolean()),
  event('e_optreq', z.int().nullable()),
  event('e_def', z.int().default(0)),
  event('e_defnone', z.string().nullable().default(null)),
  event('e_list', z.array(z.int())),
  event('e_dict', z.record(z.string(), z.int())),
  event('e_nested', Inner),
  event('e_nestedf', z.strictObject({ x: z.int() })),
  event('e_nestedl', z.array(Inner)),
  event('e_pair', z.tuple([z.int(), z.int()])),
  event('e_listf', z.array(z.number())),
  defineEvent('e_two', z.object({ item_id: z.string(), quantity: z.int() })),
)
const parse = (text: string) => EVENTS.parse({ type: RTVIType.UI_EVENT, data: readJson(text), id: null })

let logs: ReturnType<typeof captureLogs>
beforeAll(() => void (logs = captureLogs()))
afterAll(() => logs.stop())

test('the same messages are events, and they hold the same', () => {
  const rows = JSON.parse(readFileSync(join(REPO_ROOT, 'parity', 'generated', 'app_events', 'strict.json'), 'utf8')) as
    { data: string; event: unknown }[]
  // As text, because 0 and -0 are one number to the reader of an event.
  const text = (value: unknown) => JSON.stringify(value)
  const wrong = rows.filter((row) => text(parse(row.data)) !== text(row.event))
  expect(wrong.map((row) => ({ ...row, node: parse(row.data) })).slice(0, 5)).toEqual([])
  expect(rows.filter((row) => row.event !== null).length).toBeGreaterThan(400)
})

test.each(['9007199254740992', '1e300', 'NaN', 'Infinity', '-Infinity', '1e400'])('%s is no whole number here', (number) => {
  expect(parse(`{"event":"e_int","payload":{"v":${number}}}`)).toBeNull()
  // A float past 2^53 is a number like any other; those that JSON has no text for are not.
  const float = parse(`{"event":"e_float","payload":{"v":${number}}}`)
  expect(float === null).toBe(!Number.isFinite(Number(number)))
})
