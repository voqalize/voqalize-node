/**
 * Port of `unit/test_app_events.py`: what the app may send, and that nothing it sends can throw.
 *
 * What cannot exist in Node: the name made from the class name, and an alias next to a field name.
 * The three tests about the deprecated `client-message` form become one: Node does not read it
 * (approved, `voqalize.sdk.AppEvents.parse` in `parity/surface.yaml`).
 */
import { afterEach, beforeEach, expect, test } from 'vitest'
import { z } from 'zod'
import { AppEvents, defineEvent, RTVIType, type RTVIMessage } from '../../src/index.ts'
import { captureLogs } from '../support/session.ts'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => void (logs = captureLogs()))
afterEach(() => logs.stop())

const QuantitySet = defineEvent('quantity_set', z.object({ item_id: z.string(), quantity: z.int() }))
const RowRemoved = defineEvent('row_removed', z.object({ item_id: z.string(), reason: z.string().nullable().default(null) }))
const OrderConfirmed = defineEvent('confirmed', z.object({ totalPaise: z.int() }))
const EVENTS = new AppEvents(QuantitySet, RowRemoved, OrderConfirmed)

const message = (type: RTVIType, data: unknown): RTVIMessage => ({ type, data, id: null })
const ui = (event: unknown, payload: unknown) => message(RTVIType.UI_EVENT, { event, payload })
const client = (t: string, d: unknown) => message(RTVIType.CLIENT_MESSAGE, { t, d })

test('the wire name is the name it was given', () => {
  expect([QuantitySet.event, RowRemoved.event, OrderConfirmed.event]).toEqual(['quantity_set', 'row_removed', 'confirmed'])
})

test('an event arrives with its type', () => {
  expect(EVENTS.parse(ui('quantity_set', { item_id: 'li3', quantity: 5 })))
    .toEqual({ event: 'quantity_set', payload: { item_id: 'li3', quantity: 5 } })
  expect(EVENTS.parse(ui('row_removed', { item_id: 'li3' })))
    .toEqual({ event: 'row_removed', payload: { item_id: 'li3', reason: null } })
})

test('the older client-message form is not read, and is no reason to complain', () => {
  expect(EVENTS.parse(client('quantity_set', { item_id: 'li3', quantity: 5 }))).toBeNull()
  expect(EVENTS.parse(client('open_the_pod_bay_doors', {}))).toBeNull()
  expect(logs.lines).toEqual([])
})

test.each([
  ['a name it does not know', ui('never_heard_of_it', {})],
  ['a field that is missing', ui('quantity_set', { item_id: 'li3' })],
  ['a field too many', ui('quantity_set', { item_id: 'li3', quantity: 5, colour: 'red' })],
  ['text for a payload', ui('quantity_set', 'not a payload at all')],
  ['null for a payload', ui('quantity_set', null)],
  ['null for a name', ui(null, {})],
  ['a message of the app itself', client('catalog_search', { query: 'shelcal' })],
  ['text for the data', message(RTVIType.UI_EVENT, 'a string')],
  ['a list for the data', message(RTVIType.UI_EVENT, [{ event: 'quantity_set' }])],
  ['null for the data', message(RTVIType.UI_EVENT, null)],
  ['another kind of message', message(RTVIType.SEND_TEXT, { event: 'quantity_set' })],
])('nothing that an app can send throws: %s', (_, msg) => {
  expect(EVENTS.parse(msg)).toBeNull()
})

test('a set reads only the events it was handed', () => {
  const narrow = new AppEvents(QuantitySet)
  expect(narrow.parse(ui('row_removed', { item_id: 'li3' }))).toBeNull()
  expect(narrow.size).toBe(1)
  expect([...EVENTS]).toEqual([QuantitySet, RowRemoved, OrderConfirmed])
})

test('two events with one name are an error where they are declared', () => {
  const too = defineEvent('row_removed', z.object({ item_id: z.string() }))
  expect(() => new AppEvents(RowRemoved, too)).toThrow(/'row_removed'/)
})
