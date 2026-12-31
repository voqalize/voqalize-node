/**
 * Port of `unit/stage/test_state.py`: the page sends events, the brain folds them into its mirror, and the model hears
 * one line and reads the values when it asks. `ReadRequest` of the generated Python is `SLICE_HELP` and `SliceId` in
 * Node: `brain-module.test.ts` has them.
 */
import { expect, test } from 'vitest'
import { loadSpec, Mirror, renderTypescript, StagePageEvents } from '../../../src/stage/index.ts'
import { refused, type Document } from '../../support/stage-spec.ts'
import { makeStage, message, pageEvent, stageEvent } from '../../support/stage.ts'

const SPEC: Document = {
  stage: 1,
  id: 'shop',
  moves: [{ id: 'cart.add', class: 'confirmed', args: [{ name: 'path' }] }],
  slices: [
    {
      id: 'cart', doc: 'what is in their cart', window: 2,
      fields: [
        { name: 'count', type: 'integer' },
        { name: 'subtotal', type: 'number', optional: true },
        { name: 'items', type: 'array', fields: [{ name: 'name' }, { name: 'qty', type: 'integer' }, { name: 'gift_note', private: true }] },
        { name: 'email', private: true },
      ],
    },
    { id: 'listing', fields: [{ name: 'title' }, { name: 'sort', optional: true }] },
  ],
  events: [
    { id: 'cart.changed', slice: 'cart', op: 'set', note: '{by} changed the cart: {count} items' },
    { id: 'listing.sorted', slice: 'listing', note: '{by} sorted the listing' },
    { id: 'cart.emptied', slice: 'cart', op: 'clear' },
  ],
}
const CART = {
  count: 3,
  subtotal: 57980,
  items: [{ name: 'Sábana King', qty: 1, gift_note: 'para mamá' }, { name: 'Toalla', qty: 1 }, { name: 'Plumón', qty: 1 }],
  email: 'ana@example.com',
  surprise: 'not declared',
}
const make = (): Mirror => new Mirror(loadSpec(SPEC))

test('a slice that nothing reported reads as unknown, never empty', () => {
  const mirror = make()
  expect([mirror.version('cart'), mirror.value('cart')]).toEqual([0, undefined])
  expect(mirror.read('cart')).toContain('Nothing is known yet about the cart')
})

test('an event is folded, only what the spec declares, and named in one line', () => {
  const mirror = make()
  expect(mirror.fold(stageEvent('cart.changed', CART))).toEqual({
    type: 'folded', slice: 'cart', version: 1, note: '[The visitor changed the cart: 3 items]', changed: true, ask: null,
  })
  expect(mirror.value('cart')).toEqual({
    count: 3, subtotal: 57980, items: [{ name: 'Sábana King', qty: 1 }, { name: 'Toalla', qty: 1 }, { name: 'Plumón', qty: 1 }],
  })
})

test('a read gives the window and counts the rest', () => {
  const mirror = make()
  mirror.fold(stageEvent('cart.changed', CART))
  expect(mirror.read('cart').split('\n')).toEqual([
    'The cart, as the page last reported it (version 1):',
    'count: 3',
    'subtotal: 57980',
    'items (3):',
    '  - name: Sábana King; qty: 1',
    '  - name: Toalla; qty: 1',
    '  … and 1 more',
  ])
  mirror.fold(stageEvent('cart.changed', { items: CART.items.slice(0, 2) }))
  expect(mirror.read('cart')).not.toContain('more')
})

test('merge changes only what it carries, and clear empties', () => {
  const mirror = make()
  mirror.fold(stageEvent('listing.sorted', { title: 'Sábanas' }, 'agent'))
  expect(mirror.fold(stageEvent('listing.sorted', { sort: 'price_asc' }, 'agent'))?.note).toBe('[You sorted the listing]')
  expect(mirror.value('listing')).toEqual({ title: 'Sábanas', sort: 'price_asc' })
  expect(mirror.version('listing')).toBe(2)
  mirror.fold(stageEvent('cart.changed', CART))
  expect(mirror.fold(stageEvent('cart.emptied'))?.note).toBeNull()
  expect(mirror.read('cart')).toBe('The cart is empty.')
})

test('an undeclared event or slice is ignored, and said', () => {
  const mirror = make()
  expect(mirror.fold(stageEvent('cart.exploded'))).toBeNull()
  expect(mirror.read('wishlist')).toContain('there are: cart, listing')
})

test('the Stage folds a state event into its mirror', () => {
  const { stage, sent } = makeStage({ moves: loadSpec(SPEC).moveSet(), mirror: make() })
  expect(stage.handle(pageEvent('cart.changed', CART, 'agent'))).toMatchObject({ note: '[You changed the cart: 3 items]' })
  expect(stage.mirror?.version('cart')).toBe(1)
  expect(sent).toEqual([])
  expect(makeStage().stage.handle(pageEvent('cart.changed', CART))).toBeNull()
})

test('the page events parse a state event', () => {
  const parsed = StagePageEvents.parse(message('stage_event', { name: 'cart.changed', data: { count: 1 } }))
  expect(parsed).toEqual({ event: 'stage_event', payload: { name: 'cart.changed', by: 'visitor', data: { count: 1 }, callRef: null } })
})

test.each([
  [{ events: [{ id: 'cart.changed', slice: 'basket' }] }, 'not declared'],
  [{ events: [{ id: 'cart.changed', slice: 'cart', note: '{email} changed' }] }, 'plain, public'],
  [{ events: [{ id: 'cart.changed', slice: 'cart', note: '{items} changed' }] }, 'plain, public'],
  [{ slices: [{ id: 'cart', fields: [{ name: 'a', type: 'object' }] }] }, 'needs its fields'],
  [{ slices: [{ id: 'cart', fields: [{ name: 'a' }, { name: 'a' }] }] }, 'names a field twice'],
])('a bad slice or event fails when the spec is loaded: %j', (change, why) => {
  expect(refused({ ...SPEC, ...change })).toContain(why)
})

test('the TypeScript for the page keeps the private marks and drops the notes', () => {
  const text = renderTypescript(loadSpec(SPEC), { source: 's.json', command: 'c' })
  expect(text).toContain('"private": true')
  expect(text).not.toContain('changed the cart')
  expect(text).not.toContain('what is in their cart')
})

test('a value of another shape is dropped, whatever it holds', () => {
  const mirror = make()
  const items = [{ name: 'Toalla', qty: 1 }, 'not an item']
  mirror.fold(stageEvent('cart.changed', { count: '3', subtotal: true, items, email: 'a@b.c' }))
  expect(mirror.value('cart')).toEqual({ items: [{ name: 'Toalla', qty: 1 }] })
  mirror.fold(stageEvent('listing.sorted', { title: { secret: 'x' }, sort: null }))
  expect(mirror.value('listing')).toEqual({ sort: null })
})

test('the same state reported again changes nothing', () => {
  // A page reports its cart on every load: the model must not hear each time that it changed.
  const mirror = make()
  expect(mirror.fold(stageEvent('cart.changed', CART, 'agent'))).toMatchObject({ changed: true, version: 1 })
  expect(mirror.fold(stageEvent('cart.changed', CART, 'agent'))).toEqual({
    type: 'folded', slice: 'cart', version: 1, note: null, changed: false, ask: null,
  })
  mirror.fold(stageEvent('listing.sorted', { sort: 'price_asc' }))
  expect(mirror.fold(stageEvent('listing.sorted', { sort: 'price_asc' }))?.changed).toBe(false)
})
