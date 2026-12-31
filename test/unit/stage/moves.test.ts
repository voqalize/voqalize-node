/** Port of `unit/stage/test_moves.py`: moves are checked where they are declared, not in the middle of a call. */
import { expect, test } from 'vitest'
import {
  CLAIM_GAP, cueable, CueParser, Finding, Mirror, Move, MoveClass, MoveSet, PLUGIN_CLASSES, PLUGIN_DEADLINES_MS, POLICY, Refused,
  RESULT_TIMEOUTS_MS, Stage,
} from '../../../src/stage/index.ts'

const { LOOK, CONFIRMED } = MoveClass
const move = (fields: Partial<ConstructorParameters<typeof Move>[0]>): Move =>
  new Move({ id: 'x', verb: null, class: LOOK, ...fields })

test('a move that may be a cue has a verb', () => {
  const { verb, args, say } = move({ id: 'core.show', verb: 'show', args: ['target'] })
  expect([verb, args, say]).toEqual(['show', ['target'], ''])
})

test.each(['Show', 's', 'show_it', 'show2', 'core.show', 'averyveryverylongverb', '', 'show\n', 'año'])(
  'the verb %j is no short lowercase word', (verb) => {
    expect(() => move({ verb })).toThrow(new RangeError(
      `move 'x': verb '${verb === 'show\n' ? 'show\\n' : verb}' must be one lowercase word of 2 to 12 letters, with no digit, underscore or dot`,
    ))
  },
)

test.each(['name', 'function', 'tool', 'call', 'args', 'arguments', 'action', 'parameters'])(
  'the verb %s names a function call', (verb) => {
    expect(() => move({ verb })).toThrow(new RangeError(
      `move 'x': '${verb}' names a function call, and a reply that writes it is held back as one; choose another verb`,
    ))
  },
)

test('a confirmed move has no verb', () => {
  expect(() => move({ id: 'cart.add', verb: 'add', class: CONFIRMED })).toThrow(
    new RangeError("move 'cart.add' is confirmed, which is only ever made by a tool; give it no verb"),
  )
  expect(move({ id: 'cart.add', class: CONFIRMED }).verb).toBeNull()
})

test("a cue takes at most four arguments, and a tool's move twelve", () => {
  expect(() => move({ verb: 'show', args: [...'abcde'] })).toThrow(
    new RangeError("move 'x' takes 5 arguments; at most 4, since a cue carries them"),
  )
  expect(move({ verb: 'show', args: [...'abcd'] }).args).toHaveLength(4)
  expect(move({ args: [...'abcdefghijkl'] }).args).toHaveLength(12)
  expect(() => move({ args: [...'abcdefghijklm'] })).toThrow(new RangeError("move 'x' takes 13 arguments; at most 12"))
})

test('a move set refuses the same id or verb twice', () => {
  const show = move({ id: 'core.show', verb: 'show' })
  expect(() => new MoveSet([show, move({ id: 'core.show', verb: 'ring' })])).toThrow(new RangeError("two moves have the id 'core.show'"))
  expect(() => new MoveSet([show, move({ id: 'core.other', verb: 'show' })])).toThrow(
    new RangeError("moves 'core.show' and 'core.other' share the verb 'show'"),
  )
  const add = move({ id: 'cart.add', class: CONFIRMED })
  const moves = new MoveSet([show, add])
  expect([moves.byVerb('show'), moves.get('core.show')]).toEqual([show, show])
  expect([...moves.verbs]).toEqual(['show'])
  expect([moves.size, moves.has('cart.add'), moves.has('cart')]).toEqual([2, true, false])
  expect([...moves]).toEqual([show, add])
})

// Not in Python's file.

test('what a move set does not have is undefined, also under a name that every object has', () => {
  const moves = new MoveSet()
  for (const name of ['x', 'constructor', '__proto__']) expect([moves.get(name), moves.byVerb(name)]).toEqual([undefined, undefined])
})

test('a move set that refused one is as it was', () => {
  const moves = new MoveSet([move({ id: 'a', verb: 'show' })])
  expect(() => moves.add(move({ id: 'b', verb: 'show' }))).toThrow(RangeError)
  expect([moves.size, moves.has('b')]).toEqual([1, false])
})

test('a move needs an id, and words in its claims and objects', () => {
  expect(() => move({ id: ' \u001c' })).toThrow(new RangeError('a move needs an id'))
  expect(() => move({ objects: ['room', '...'] })).toThrow(new RangeError("move 'x': object '...' needs a word"))
  for (const claim of ['', '*', 'opening *', '* it', 'a ** b']) {
    expect(() => move({ claims: [claim] })).toThrow(
      new RangeError(`move 'x': claim '${claim}' needs words, with a '*' only between two of them`),
    )
  }
  expect(move({ claims: ['opening the * calendar'] }).claims).toEqual(['opening the * calendar'])
  expect(CLAIM_GAP).toBe(3)
})

test('a move does not change, whatever happens to what it was made from', () => {
  for (const key of ['args', 'claims', 'objects'] as const) {
    const given = ['a']
    const made = move({ [key]: given })
    given.push('b')
    expect(made[key]).toEqual(['a'])
    expect(() => (made[key] as string[]).push('b')).toThrow(TypeError)
  }
  const made = move({})
  expect(() => Object.assign(made, { id: 'y' })).toThrow(TypeError)
})

test('every class has its policy, and only a confirmed move may not be a cue', () => {
  const rows = Object.values(MoveClass).map((name) => {
    const { deliveries, retries, needsEffect, needsUndo, tellsModel, serial } = POLICY[name]
    return [name, deliveries.join('+'), retries, needsEffect, needsUndo, tellsModel, serial, cueable(name)]
  })
  expect(rows).toEqual([
    ['look', 'cue+tool', 0, false, false, 'on_failure', false, true],
    ['navigate', 'cue+tool', 1, false, false, 'always', true, true],
    ['reversible', 'cue+tool', 1, true, true, 'always', true, true],
    ['confirmed', 'tool', 0, true, false, 'talk_through', true, false],
  ])
})

// What plain JavaScript can leave out: `never` keeps the compiler from saying it first.
const GOOD_MOVE = { id: 'a', verb: null, class: LOOK }
const dispatch = () => {}
test.each<[string, () => unknown]>([
  ['Move: its fields must be an object', () => new Move(undefined as never)],
  ['Move: id must be text', () => new Move({ ...GOOD_MOVE, id: undefined } as never)],
  ['Move: verb must be text, or null for a move that only a tool makes', () => new Move({ id: 'a', class: LOOK } as never)],
  ['Move: class must be one of look, navigate, reversible, confirmed', () => new Move({ id: 'a', verb: 'show' } as never)],
  ['Move: class must be one of look, navigate, reversible, confirmed', () => new Move({ ...GOOD_MOVE, class: 'constructor' } as never)],
  ['MoveSet: a move must be a Move', () => new MoveSet([{ id: 'a' }] as never)],
  ['MoveSet: a move must be a Move', () => new MoveSet().add(undefined as never)],
  ['Stage: its options must be an object', () => new Stage(undefined as never)],
  ['Stage: dispatch must be a function', () => new Stage({ moves: [] } as never)],
  ['Stage: moves must be a MoveSet or a list of moves', () => new Stage({ dispatch } as never)],
  ['Mirror: the spec must be one that loadSpec gave', () => new Mirror(undefined as never)],
  ['Mirror: the spec must be one that loadSpec gave', () => new Mirror({ stage: 1, id: 'shop' } as never)],
  ['CueParser: the verbs must be a list or a set of words', () => new CueParser(undefined as never)],
  ['Finding: its fields must be an object', () => new Finding(undefined as never)],
  ['Finding: where must be text', () => new Finding({ level: 'error', message: 'x' } as never)],
  ['Refused: move must be text', () => new Refused(undefined as never, null, 'running')],
])('a field that is not there is named: %s', (message, make) => {
  expect(make).toThrow(new TypeError(message))
})

test('what every call shares cannot be changed', () => {
  for (const shared of [MoveClass, POLICY, PLUGIN_CLASSES, PLUGIN_DEADLINES_MS, RESULT_TIMEOUTS_MS]) expect(Object.isFrozen(shared)).toBe(true)
  for (const policy of Object.values(POLICY)) expect([policy, policy.deliveries].every(Object.isFrozen)).toBe(true)
  expect(() => (POLICY.confirmed.deliveries as string[]).push('cue')).toThrow(TypeError)
  const page = PLUGIN_CLASSES.page as Set<MoveClass>
  expect(() => page.add('confirmed')).toThrow(TypeError)
  expect(() => Set.prototype.add.call(page, 'confirmed')).toThrow(TypeError)
  expect(() => Object.assign(page, { has: () => true })).toThrow(TypeError)
  page.forEach((_, __, set) => expect(set).toBe(page))
  expect([...page]).toEqual(['look', 'navigate', 'reversible'])
})

test('a set that cannot be changed reads as any other', () => {
  const page = PLUGIN_CLASSES.page
  const all: string[] = []
  page.forEach((item, same) => all.push(item, same))
  expect(all).toEqual(['look', 'look', 'navigate', 'navigate', 'reversible', 'reversible'])
  expect([page.size, page.has('look'), page.has('confirmed')]).toEqual([3, true, false])
  expect([[...page.keys()], [...page.values()]]).toEqual([[...page], [...page]])
  expect([...page.entries()][0]).toEqual(['look', 'look'])
  const two = new Set<MoveClass>(['look', 'confirmed'])
  expect([page.union(two).size, [...page.intersection(two)], page.difference(two).size, page.symmetricDifference(two).size]).toEqual([4, ['look'], 2, 3])
  expect([page.isSubsetOf(two), page.isSupersetOf(new Set(['look'])), page.isDisjointFrom(two)]).toEqual([false, true, false])
  expect(two.intersection(page)).toEqual(new Set(['look']))
})
