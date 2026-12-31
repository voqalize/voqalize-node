/**
 * Port of `unit/stage/test_kits.py`. `a_kit_event_folds_into_its_slice` needs the mirror, and is with it in
 * the director's tests.
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { checkSpec, claimIn, KITS_DIR, loadKit, loadSpec, promiseIn, renderTypescript } from '../../../src/stage/index.ts'
import { refused, small, type Document } from '../../support/stage-spec.ts'

const commerce = (more: Document = {}): Document => ({ id: 'commerce', major: 1, ...more })

test('every kit that comes with the SDK loads and checks clean', () => {
  const kits = readdirSync(KITS_DIR).map((name) => name.replace(/\.json$/, '')).sort()
  expect(kits).toEqual(['commerce', 'watch'])
  for (const id of kits) {
    const spec = loadSpec(small({ kits: [{ id, major: Number(loadKit(id).version.split('.')[0]) }] }))
    expect(checkSpec(spec).filter(({ level }) => level === 'error')).toEqual([])
  }
})

test('a spec takes a kit whole or in part', () => {
  const whole = loadSpec(small({ kits: [commerce()] }))
  expect(whole.moveSet().has('commerce.filter')).toBe(true)
  expect([...whole.moveSet().verbs]).toEqual(expect.arrayContaining(['filter', 'sort']))
  expect(whole.slices.map(({ id }) => id).sort()).toEqual(['cart', 'listing'])
  const part = loadSpec(small({ kits: [commerce({ moves: ['commerce.sort'] })] }))
  expect(part.moves.map(({ id }) => id)).toEqual(['commerce.sort'])
  expect(part.slices.map(({ id }) => id).sort()).toEqual(['cart', 'listing'])
})

test('a kit merged once survives being written out and loaded', () => {
  const kits = [commerce(), { id: 'watch', major: 1, events: { 'view.changed': { react: 'speak', ask: 'Help with {label}' } } }]
  const plugins = [{ name: 'p', major: 1, side: 'page', class: 'look', deadline_ms: 5 }]
  const spec = loadSpec(small({ kits, plugins, $schema: 'x' }))
  const again = loadSpec(JSON.stringify(spec))
  expect(again).toEqual(spec)
  expect(again.sha256).toBe(spec.sha256)
  expect(loadSpec(spec as unknown as Document)).toEqual(spec)
})

test('commerce 1.2 has cues to compare, for a variant and for the cart', () => {
  const kit = loadKit('commerce')
  expect(kit.version).toBe('1.2.0')
  const cues = kit.moves.filter(({ verb }) => verb !== null).map((move) => [move.id, move.verb, move.class, move.args.map(({ name }) => name)])
  expect(cues.sort()).toEqual([
    ['commerce.cart_show', 'cart', 'look', ['open']],
    ['commerce.compare', 'compare', 'look', ['first', 'second', 'third', 'fourth']],
    ['commerce.filter', 'filter', 'reversible', ['facet', 'value', 'path']],
    ['commerce.sort', 'sort', 'reversible', ['order', 'path']],
    ['commerce.variant', 'variant', 'reversible', ['option', 'value']],
  ])
  const move = (id: string) => kit.moves.find((each) => each.id === id)!
  expect(move('commerce.compare').args.map(({ required }) => required)).toEqual([true, true, false, false])
  expect(move('commerce.compare').args.map(({ type }) => type)).toEqual(['integer', 'integer', 'integer', 'integer'])
  expect([move('commerce.cart_add').verb, move('commerce.cart_update').verb]).toEqual([null, null])
  const spec = loadSpec(small({ kits: [commerce()] }))
  for (const verb of ['compare', 'variant', 'cart']) {
    expect(spec.moveSet().byVerb(verb)).toBeDefined()
    expect(spec.promptLines().some((line) => line.startsWith(`{${verb}`))).toBe(true)
  }
})

test.each<[string, string, boolean]>([
  ['commerce.compare', 'Let me compare the first and the third.', true],
  ['commerce.compare', 'Te comparo las dos sábanas.', true],
  ['commerce.compare', 'The first is cheaper than the third.', false],
  ['commerce.variant', "I'm choosing the King size for you.", true],
  ['commerce.variant', 'Elijo la talla M.', true],
  ['commerce.variant', "I'll pick the variant in blue.", true],
  ['commerce.variant', 'It comes in Queen and King.', false],
  ['commerce.cart_show', 'Te abro el carro.', true],
  ['commerce.cart_show', "I'm opening your cart now.", true],
  ['commerce.cart_show', 'Your cart has two sheets.', false],
])('%s hears its promise: %s', (id, sentence, promised) => {
  const move = loadKit('commerce').moves.find((each) => each.id === id)!.move()
  expect(move.claims.some((claim) => claimIn(claim, sentence)) || promiseIn(move.objects, sentence) !== null).toBe(promised)
})

test.each<[Document[], Document[], string]>([
  [[{ id: 'bank', major: 1 }], [], "no kit 'bank'"],
  [[commerce({ major: 2 })], [], "kit 'commerce' is version 1.2.0; the spec wants 2.x"],
  [[commerce({ moves: ['commerce.teleport', 'commerce.fly'] })], [], "kit 'commerce' has no move commerce.fly, commerce.teleport"],
  [[commerce({ events: { 'cart.gone': { react: 'note' } } })], [], "kit 'commerce' has no event cart.gone"],
  [[commerce()], [{ id: 'commerce.sort', verb: 'sort', class: 'look' }], "'commerce.sort' is kit 'commerce''s; the spec declares it otherwise"],
  [[commerce()], [{ id: 'shop.sort', verb: 'sort', class: 'reversible' }], "moves 'shop.sort' and 'commerce.sort' share the verb 'sort'"],
  // In Python's order, where JavaScript puts the emoji first.
  [[commerce({ moves: ['\u{1f6d2}', '\uffff'] })], [], "kit 'commerce' has no move \uffff, \u{1f6d2}"],
  // Approved difference: it says where in the kit the fault is, which Python does not.
  [[commerce(), { id: 'watch' }], [], 'kits.1.major: Field required'],
  [[{ id: 'watch', major: 1, events: { 'view.changed': { react: 'speak' } } }], [], "kits.0.events.view.changed: event 'view.changed' speaks: say what about, in 'ask'"],
  [[commerce()], [{ id: 'commerce.sort' }], 'moves.0.class: Field required'],
])('a kit taken wrong is refused: %j %j', (kits, moves, why) => {
  expect(refused(small({ kits, moves }))).toBe(why)
})

const PRICES: Document = {
  name: 'store.prices', major: 1, side: 'page', class: 'look',
  args: [{ name: 'paths', type: 'array' }],
  output: [{ name: 'path' }, { name: 'price', type: 'number' }],
  egress: ['https://shop.example.com'],
  deadline_ms: 3000,
}

test('a plugin is declared with its bounds', () => {
  const spec = loadSpec(small({ plugins: [PRICES] }))
  expect(spec.plugins[0]).toMatchObject({ egress: ['https://shop.example.com'], deadlineMs: 3000, pii: false })
  const text = renderTypescript(spec, { source: 's', command: 'c' })
  expect(text).toContain('"egress"')
  expect(text).toContain('"store.prices"')
})

test.each<[Document, string | null]>([
  [{ class: 'confirmed' }, 'a page plugin may be look, navigate, reversible, not confirmed'],
  [{ side: 'brain', egress: [], deadline_ms: 20 }, null],
  [{ side: 'brain', egress: [], class: 'reversible' }, 'a brain plugin may be look, not reversible'],
  [{ side: 'brain', deadline_ms: 20 }, "a brain plugin never reaches a customer's site; a read of the site runs on the page"],
  [{ deadline_ms: 9000 }, 'a page plugin answers within 5000 ms, not 9000'],
  [{ side: 'brain', egress: [], deadline_ms: 50 }, 'a brain plugin answers within 20 ms, not 50'],
  [{ egress: ['http://shop.example.com'] }, "egress 'http://shop.example.com' must be an https origin, with no path"],
  [{ egress: ['https://shop.example.com/graphql'] }, "egress 'https://shop.example.com/graphql' must be an https origin, with no path"],
])('a plugin keeps its bounds: %j', (change, why) => {
  const document = small({ plugins: [{ ...PRICES, ...change }] })
  if (why === null) expect(loadSpec(document).plugins[0]!.side).toBe('brain')
  else expect(refused(document)).toBe(`plugins.0: plugin 'store.prices': ${why}`)
})

// Not in Python's file.

test('a kit is looked up by its name only', () => {
  for (const id of ['bank', '', '../stage.schema', '../kits/watch', 'watch\0', 'WATCH']) {
    expect(() => loadKit(id)).toThrow(new RangeError(`no kit '${id}'`))
  }
})

test("the kits and the schema are Python's, byte for byte", () => {
  const hash = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')
  expect(hash(join(KITS_DIR, 'commerce.json'))).toBe('7310a7a1cd890b899a16f2c77af5a065965e3afe045e197755882ab2864375e9')
  expect(hash(join(KITS_DIR, 'watch.json'))).toBe('0a8bdf5cee1d822006177af9bab6dc6d55de8f8e5c28e1bfe098db4a69d73a3e')
  expect(hash(join(KITS_DIR, '..', 'stage.schema.json'))).toBe('df064932e7bce4c2a505e4ebf6c79fd3a4e8fb8f65fa27f14e2188001939bf27')
})
