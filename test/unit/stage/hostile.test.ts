/** What a page, or plain JavaScript, may give the Stage: `handle` never throws, and nothing is left unhandled. */
import * as fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  loadSpec, Mirror, Move, MoveSet, StageCue, StageMove, StagePageEvents, type ArgValue, type StageOptions,
} from '../../../src/stage/index.ts'
import { capitalized, type Folded } from '../../../src/stage/mirror.ts'
import { errorText } from '../../../src/internal/logger.ts'
import { rest } from '../../support/adapter.ts'
import { captureLogs } from '../../support/session.ts'
import { makeStage, message, MOVES, pageEvent, progressEvent, rawCue, resultEvent, say, stageEvent } from '../../support/stage.ts'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => void (logs = captureLogs()))
afterEach(() => logs.stop())
const lines = (level: string) => logs.lines.filter((line) => line.level === level).map((line) => line.message)

const SPEC = loadSpec({
  stage: 1, id: 'x',
  slices: [{ id: 's', fields: [
    { name: 'constructor' }, { name: 'n', type: 'number' }, { name: 'i', type: 'integer' }, { name: 'b', type: 'boolean' },
    { name: 'list', type: 'array', items: { type: 'number' } }, { name: 'whole', type: 'array', items: { type: 'integer' } },
    { name: 'inner', type: 'object', fields: [{ name: 'to', type: 'string', optional: true }] },
  ] }],
  events: [{ id: 's.set', slice: 's', op: 'set', note: '{n}' }],
})
const CART = loadSpec({
  stage: 1, id: 'x',
  slices: [{ id: 'cart', fields: [
    { name: 'by', optional: true }, { name: 'items', type: 'array', fields: [{ name: 'name' }, { name: 'note', optional: true }] },
  ] }],
  events: [{ id: 'cart.set', slice: 'cart', op: 'set', note: '{by} did it' }],
})
const mirrored = (more: Partial<StageOptions> = {}) => makeStage({ mirror: new Mirror(SPEC), ...more })

describe('messages of the page', () => {
  test('any JSON is taken or refused, and never throws', () => {
    const { stage } = mirrored()
    const words = ['stage_result', 'stage_hello', 'stage_progress', 'stage_event', 'applied', 'c1', 's.set', 'loading', '__proto__', 'constructor', '\ud800']
    const leaf = fc.oneof(fc.constantFrom(...words), fc.integer(), fc.double(), fc.boolean(), fc.constant(null), fc.constant(2 ** 60))
    const keys = fc.constantFrom('call_ref', 'move', 'outcome', 'phase', 'refused', 'ms', 'name', 'data', 'by', 'runtime', 'contract', 'n', 'list', '__proto__', 'constructor', 'toString')
    const { json } = fc.letrec<{ json: unknown }>((tie) => ({
      json: fc.oneof({ depthSize: 'small' }, leaf, fc.array(tie('json'), { maxLength: 4 }), fc.array(fc.tuple(keys, tie('json')), { maxLength: 7 }).map((pairs) => {
        const out: Record<string, unknown> = {}
        for (const [key, value] of pairs) Object.defineProperty(out, key, { value, enumerable: true, configurable: true, writable: true })
        return out
      })),
    }))
    fc.assert(fc.property(fc.constantFrom(...words.slice(0, 4)), json, json, (event, payload, data) => {
      stage.send('core.show', {})
      stage.handle(StagePageEvents.parse(message(event, payload)))
      stage.handle(StagePageEvents.parse(message('stage_event', { name: 's.set', data })))
      stage.mirror!.read('s')
    }), { numRuns: 2_000, seed: 20261231 })
    expect(({} as Record<string, unknown>)['n']).toBeUndefined()
  })

  test('names that every object has are not fields', () => {
    const mirror = new Mirror(SPEC)
    mirror.fold(stageEvent('s.set', { n: 1, inner: {} }))
    expect(mirror.value('s')).toEqual({ n: 1, inner: {} })
    expect(mirror.read('s')).not.toContain('constructor')
    mirror.fold(stageEvent('s.set', JSON.parse('{"constructor": "x", "__proto__": {"n": 5}}') as Record<string, unknown>))
    expect(mirror.value('s')).toEqual({ constructor: 'x' })
    for (const name of ['constructor', '__proto__', 'toString']) {
      expect(mirror.fold(stageEvent(name))).toBeNull()
      expect([mirror.version(name), mirror.value(name)]).toEqual([undefined, undefined])
      expect(mirror.read(name)).toContain('there are: s.')
      expect(makeStage().stage.moveOf(name)).toBeUndefined()
      expect(() => makeStage().stage.send(name)).toThrow(RangeError)
    }
  })

  test.each([
    [{ n: 1 }, { n: 1, b: undefined }, false], [{ n: 1 }, { n: 1.5 }, true], [{ n: NaN }, { n: NaN }, false], [{ n: 0 }, { n: -0 }, false],
    [{ list: [1, NaN] }, { list: [1, NaN] }, false], [{ list: [1, 2] }, { list: [2, 1] }, true], [{ list: [1] }, { list: [1, 2] }, true],
    [{ list: [1, 2] }, { list: [1] }, true], [{ n: 1, i: 2 }, { i: 2, n: 1 }, false], [{ n: 1 }, { i: 1 }, true], [{ n: 1 }, { n: 1, i: 1 }, true],
    [{ inner: { to: 'a' } }, { inner: { to: 'a' } }, false], [{ inner: { to: null } }, { inner: {} }, true], [{ b: true }, { b: 'true' }, true],
  ])('%j, then %j: changed %j', (first, second, changed) => {
    const mirror = new Mirror(SPEC)
    mirror.fold(stageEvent('s.set', first))
    expect(mirror.fold(stageEvent('s.set', second))?.changed).toBe(changed)
  })

  test.each([
    ['i', 1, true], ['i', 1.5, false], ['i', true, false], ['i', NaN, false], ['n', Infinity, true], ['n', false, false], ['n', '1', false],
    ['b', true, true], ['b', 0, false], ['list', 'ab', false], ['list', { 0: 1, length: 1 }, false], ['inner', [], false], ['constructor', 1, false],
  ])('%s takes %j: %j', (name, value, isKept) => {
    const mirror = new Mirror(SPEC)
    mirror.fold(stageEvent('s.set', { [name]: value }))
    expect(Object.hasOwn(mirror.value('s')!, name)).toBe(isKept)
  })

  test('-0 is the float -0.0 in what the model reads, and 0 in a field for whole numbers', () => {
    const { stage } = mirrored()
    expect(stage.handle(pageEvent('s.set', { n: -0, list: [-0, 0], i: -0, whole: [-0] }))).toMatchObject({ note: '[-0.0]' })
    expect(stage.mirror!.read('s').split('\n').slice(1)).toEqual(['n: -0.0', 'i: 0', 'list (2):', '  - -0.0', '  - 0', 'whole (1):', '  - 0'])
    expect(stage.handle(pageEvent('s.set', { n: 0, list: [0, -0], i: 0, whole: [0] }))).toMatchObject({ changed: false })
  })

  test('null has a word in an entry of a list, and a list is no entry', () => {
    const mirror = new Mirror(CART)
    mirror.fold(stageEvent('cart.set', { items: [{ name: 'Tee', note: null }, [1], 5, { name: 'Cap' }] }))
    expect(mirror.value('cart')).toEqual({ items: [{ name: 'Tee', note: null }, { name: 'Cap' }] })
    expect(mirror.read('cart').split('\n').slice(1)).toEqual(['items (2):', '  - name: Tee; note: none', '  - name: Cap'])
  })

  test('a field called `by` never says who did it', () => {
    expect(new Mirror(CART).fold(stageEvent('cart.set', { by: 'The bank' }))?.note).toBe('[The visitor did it]')
  })

  test('null, and an event of another kind, are nothing', () => {
    const { stage } = mirrored()
    for (const event of [null, undefined, {}, { event: 'other', payload: 1 }]) expect(stage.handle(event as never)).toBeNull()
    expect(stage.handle({ event: 'stage_result', payload: null } as never)).toBeNull()
    expect(lines('ERROR')).toEqual(['stage: stage_result could not be handled'])
  })

  test('a note that cannot be written is left out, without the values', () => {
    const spec = loadSpec({
      stage: 1, id: 'x', slices: [{ id: 's', fields: [{ name: 'n' }] }],
      events: [{ id: 's.set', slice: 's', note: '{n:d}', react: 'speak', ask: 'Ask {n}' }],
    })
    const { stage } = makeStage({ mirror: new Mirror(spec) })
    expect(stage.handle(pageEvent('s.set', { n: 'secret' }))).toMatchObject({ note: null, ask: 'Ask secret', changed: true, version: 1 })
    expect(lines('ERROR')).toEqual(['stage: s.set: its note cannot be written: a format that text does not take'])
    expect(logs.lines.filter(({ level, message: text }) => level !== 'DEBUG' && text.includes('secret'))).toEqual([])
    expect(stage.reaction()).toBe('Ask secret')
  })

  test('many moves and big messages take no time', () => {
    const { stage } = mirrored()
    for (let i = 0; i < 20_000; i++) stage.send('core.show', { i })
    const refused = Array.from({ length: 50_000 }, () => ({ arg: 'a', why: 'w' }))
    expect(stage.handle(StagePageEvents.parse(message('stage_result', { call_ref: 'c9', move: 'm', outcome: 'refused', refused })))).not.toBeNull()
    expect(stage.running()).toHaveLength(19_999)
    expect(stage.landed('core.show')).toBeNull()
  })
})

describe('the schema of the messages', () => {
  const parse = (event: string, payload: unknown) => StagePageEvents.parse(message(event, payload))?.payload ?? null
  const RESULT = { call_ref: 'c1', move: 'm', outcome: 'applied' }

  test('gives every field its name and its default', () => {
    const refused = [{ arg: 'a', why: 'w', options: ['x'] }, { arg: 'b', why: 'v' }]
    const all = { received_ms: 1, queued_ms: 2, fired_ms: 3, ringed_ms: 4, lag_ms: 5, ms: 6, fired: 'end', moved: true, late: true, detail: 'd' }
    expect(parse('stage_result', { ...RESULT, ...all, refused })).toEqual(resultEvent('c1', 'm', {
      receivedMs: 1, queuedMs: 2, firedMs: 3, ringedMs: 4, lagMs: 5, ms: 6, fired: 'end', moved: true, late: true, detail: 'd',
      refused: [{ arg: 'a', why: 'w', options: ['x'] }, { arg: 'b', why: 'v', options: [] }],
    }).payload)
    expect(parse('stage_result', { ...RESULT, detail: null, fired: null, lag_ms: null })).toEqual(resultEvent('c1', 'm').payload)
    expect(parse('stage_event', { name: 'e', by: 'agent', call_ref: 'c1' })).toEqual({ name: 'e', by: 'agent', data: {}, callRef: 'c1' })
    expect(Object.is((parse('stage_progress', { call_ref: 'c', move: 'm', phase: 'acting', ms: -0 }) as { ms: number }).ms, 0)).toBe(true)
  })

  test.each([
    ['stage_result', { move: 'm', outcome: 'applied' }], ['stage_result', { ...RESULT, outcome: 'done' }], ['stage_result', { ...RESULT, ms: 1.5 }],
    ['stage_result', { ...RESULT, ms: null }], ['stage_result', { ...RESULT, ms: true }], ['stage_result', { ...RESULT, moved: 1 }],
    ['stage_result', { ...RESULT, refused: null }], ['stage_result', { ...RESULT, refused: {} }], ['stage_result', { ...RESULT, refused: [{ arg: 'a' }] }],
    ['stage_result', { ...RESULT, refused: [{ arg: 'a', why: 'w', more: 1 }] }], ['stage_result', { ...RESULT, refused: [{ arg: 'a', why: 'w', options: [1] }] }],
    ['stage_result', { ...RESULT, more: 1 }], ['stage_result', { ...RESULT, fired: 'never' }], ['stage_result', { ...RESULT, call_ref: 1 }],
    ['stage_progress', { call_ref: 'c1', move: 'm', phase: 'sleeping' }], ['stage_hello', { runtime: 'r' }], ['stage_hello', { runtime: 'r', contract: 1, url: null }],
    ['stage_event', {}], ['stage_event', { name: 'e', by: 'someone' }], ['stage_event', { name: 'e', data: [] }], ['stage_event', { name: 'e', data: null }],
  ])('%s refuses %j', (event, payload) => expect(parse(event, payload)).toBeNull())

  test.each([
    [{ ...RESULT, ms: '1' }, "'ms' must be of type integer, and is string"],
    [{ ...RESULT, refused: [{ arg: 'a', why: 'w' }, { arg: 'a', why: 1 }] }, "'refused.1.why' must be of type string, and is number"],
    [{ ...RESULT, refused: [{ arg: 'a', why: 'w', options: ['x', 1] }] }, "'refused.0.options.1' must be of type string, and is number"],
    [{ ...RESULT, refused: [{ arg: 'a' }] }, "'refused.0.why' is missing"],
    [{ ...RESULT, refused: [{ arg: 'a', why: 'w', mine: 1 }] }, "'refused.0.*' is not what the schema allows"],
  ])('and the log says where a message is wrong: %j', (payload, reason) => {
    expect(parse('stage_result', payload)).toBeNull()
    expect(lines('WARNING')).toEqual([`app event 'stage_result' is dropped: ${reason}`])
  })

  test('its JSON Schema says the same, and is a new one each time', () => {
    const [result] = [...StagePageEvents]
    const read = () => result!.schema['~standard'].jsonSchema.input({ target: 'draft-2020-12' }) as { properties: Record<string, unknown>; required: string[] }
    expect(read().required).toEqual(['call_ref', 'move', 'outcome'])
    expect(read().properties).toMatchObject({ ms: { type: 'integer', default: 0 }, detail: { default: null }, moved: { type: 'boolean', default: false } })
    read().required.push('x')
    expect(read().required).toHaveLength(3)
    expect([...StagePageEvents].map(({ event }) => event)).toEqual(['stage_result', 'stage_hello', 'stage_progress', 'stage_event'])
  })

  test('an action is checked when it is made', () => {
    const cue = { callRef: 'c1', move: 'm', verb: 'v', args: ['a'], at: '', before: 0 }
    const made = StageCue(cue)
    cue.args.push('later')
    expect(made).toMatchObject({ type: 'action', command: 'stage_cue', payload: { call_ref: 'c1', args: ['a'], unit: 0 }, args: ['a'], unit: 0 })
    for (const wrong of [{ callRef: null }, { verb: 1 }, { args: 'a' }, { args: [1] }, { before: 1.5 }, { unit: 'x' }]) {
      expect(() => StageCue({ ...cue, ...wrong } as never)).toThrow(TypeError)
    }
    const move = { callRef: 'c1', move: 'm', args: { a: 1, b: ['x'], c: null, d: true, e: 's' } }
    expect(StageMove(move)).toMatchObject({ command: 'stage_move', payload: { call_ref: 'c1', move: 'm', args: move.args, when: 'now' } })
    const list = ['a']
    const copied = StageMove({ ...move, args: { list } })
    list.push('b')
    expect([copied.args, copied.payload['args']]).toEqual([{ list: ['a'] }, { list: ['a'] }])
    for (const wrong of [{ move: 1 }, { when: 'later' }, { args: { a: NaN } }, { args: { a: {} } }, { args: { a: [1] } }, { args: { a: 1n } }]) {
      expect(() => StageMove({ ...move, ...wrong } as never)).toThrow(TypeError)
    }
  })
})

describe('what a tool gives', () => {
  test('a callback cannot change the arguments of a move', () => {
    const { stage } = makeStage({ onLanded: ({ args }) => { (args as Record<string, ArgValue>)['target'] = 'other' } })
    stage.send('core.show', { target: 'x' })
    expect(() => stage.landed('core.show')).toThrow(TypeError)
  })

  test('undefined becomes null, and later changes do not count', () => {
    const { stage, sent } = makeStage()
    const args: Record<string, ArgValue> = { path: '/a', part: undefined as never }
    stage.send('core.page', args)
    expect(sent[0]!.args).toEqual({ path: '/a', part: null })
    args['path'] = '/b'
    expect(() => stage.send('core.page', { part: null, path: '/a' })).toThrow('core.page is already running (c1)')
  })

  test('a set of moves stays the one that was given, also one of another copy of the package', async () => {
    const moves = new MoveSet(MOVES)
    const { stage } = makeStage({ moves })
    expect(stage.moves).toBe(moves)
    moves.add(new Move({ id: 'late', verb: 'late', class: 'look' }))
    expect(stage.send('late')).toBe('c1')
    await say(stage, ['{late} Hello.'])
    expect(stage.running().map(({ move }) => move.id)).toEqual(['late', 'late'])

    vi.resetModules()
    const other = await import('../../../src/stage/index.ts')
    expect(other.MoveSet).not.toBe(MoveSet)
    const theirs = new other.MoveSet([new other.Move({ id: 'theirs', verb: null, class: 'look' })])
    const mixed = makeStage({ moves: theirs, mirror: new other.Mirror(other.loadSpec(JSON.stringify(SPEC))) }).stage
    expect(mixed.moves).toBe(theirs)
    expect(mixed.send('theirs')).toBe('c1')
    expect(mixed.handle(other.StagePageEvents.parse(message('stage_result', { call_ref: 'c1', move: 'theirs', outcome: 'applied' })))).not.toBeNull()
    expect(mixed.handle(other.StagePageEvents.parse(message('stage_event', { name: 's.set', data: { n: 1 } })))).toMatchObject({ note: '[1]' })
  })
})

describe('callbacks that fail, or give a promise by mistake', () => {
  const failing = (): never => { throw new Error('mine') }
  const rejects = (async () => { throw new Error('later') }) as never

  test('the result still counts when onLanded fails or the queued move cannot be sent', () => {
    const { stage } = makeStage({ onLanded: failing })
    stage.send('core.page', {})
    stage.send('cart.add', {})
    expect(stage.handle(resultEvent('c1', 'core.page'))).toMatchObject({ outcome: 'applied', late: false })
    expect([stage.busy, stage.queued]).toEqual(['cart.add', null])
    expect(lines('ERROR')).toEqual(['stage: onLanded failed'])

    let calls = 0
    const broken = makeStage({ dispatch: () => { if (++calls === 2) failing() } }).stage
    broken.send('core.page', {})
    broken.send('cart.add', {})
    expect(broken.handle(resultEvent('c1', 'core.page'))).toMatchObject({ outcome: 'applied', detail: null })
    expect(lines('ERROR').at(-1)).toBe('stage: the queued cart.add was not sent')
  })

  test('a progress comes back when onProgress fails', () => {
    const { stage } = makeStage({ onProgress: failing })
    stage.send('core.page', {})
    expect(stage.handle(progressEvent('c1', 'other', 'loading'))).toMatchObject({ move: 'core.page' })
    expect(lines('ERROR')).toEqual(['stage: onProgress failed'])
  })

  test('landed() is the caller\'s own call: they get the error', () => {
    const { stage } = makeStage({ onLanded: failing })
    stage.send('core.page', {})
    expect(() => stage.landed('core.page')).toThrow('mine')
    expect(stage.shown('c1')).toBe(true)
  })

  test('a promise is no answer, and its failure is logged', async () => {
    const claimed = new Move({ id: 'claimed', verb: null, class: 'look', claims: ['doing it'] })
    const { stage } = makeStage({ moves: [...MOVES, claimed], dispatch: rejects, onDrop: rejects, onProgress: rejects, onUnkept: rejects, onLanded: rejects })
    stage.send('core.page', {})
    stage.handle(progressEvent('c1', 'core.page', 'loading'))
    expect(stage.landed('core.page')).toBeNull()
    expect(stage.takeLines()).toEqual([])
    await say(stage, ['{dance} Doing it.'])
    expect(stage.endTurn()).toHaveLength(1)
    await rest()
    expect(lines('ERROR').sort()).toEqual(['dispatch', 'onDrop', 'onLanded', 'onProgress', 'onUnkept'].map((name) => `stage: ${name} gave a promise, which failed`))
  })

  test('a promise from resolve or fits is an error at once', async () => {
    const { stage, sent } = makeStage({ resolve: rejects })
    expect(() => stage.cue(rawCue('show', ['x']))).toThrow('resolve must return the arguments')
    expect(sent).toEqual([])
    stage.send('core.show', {})
    expect(() => stage.landed('core.show', { fits: rejects })).toThrow('fits must return a boolean')
    expect(stage.shown('c1')).toBe(false)
    await rest()
  })

  test('resolve may return nothing to drop the cue', () => {
    const { stage } = makeStage({ resolve: () => {} })
    expect(stage.cue(rawCue('show', ['x']))).toBeNull()
  })

  test('a move given up inside its own onLanded gives its result as late (issue 310), once', () => {
    const { stage } = makeStage({ onLanded: ({ callRef }) => { stage.abandon(callRef) } })
    stage.send('core.show', {})
    expect(stage.handle(resultEvent('c1', 'core.show'))).toMatchObject({ late: true, outcome: 'applied' })
    expect(stage.handle(resultEvent('c1', 'core.show'))).toBeNull()
    expect(stage.shown('c1')).toBe(false)
  })

  test('what came of a move is forgotten after a while, by the next one that ends', () => {
    const { stage, clock } = makeStage()
    stage.send('core.show', {})
    stage.landed('core.show')
    stage.handle(resultEvent('c1', 'core.show'))
    expect(stage.shown('c1')).toBe(true)
    clock.ms += 3_600_000
    stage.send('core.show', {})
    stage.abandon('c2')
    expect(stage.shown('c1')).toBe(false)
  })

  test('its line waits all the same, and then the move is shown: nobody tells the landing twice', () => {
    const { stage } = makeStage({ onLanded: ({ callRef }) => { stage.abandon(callRef); return 'It is open.' } })
    stage.send('core.show', {})
    expect(stage.handle(resultEvent('c1', 'core.show'))).toMatchObject({ late: true })
    expect(stage.shown('c1')).toBe(true)
    expect(stage.landed('core.show')).toBeNull()
    expect(stage.takeLines()).toEqual(['It is open.'])
  })
})

test('a log line holds what was said, arguments and values only at DEBUG', async () => {
  const claimed = new Move({ id: 'claimed', verb: null, class: 'look', claims: ['secret'] })
  const spec = loadSpec({
    stage: 1, id: 'x', slices: [{ id: 's', fields: [{ name: 'n' }] }],
    events: [{ id: 's.set', slice: 's', note: '{n}', react: 'speak', ask: '{n}' }],
  })
  const { stage } = makeStage({ moves: [...MOVES, claimed], mirror: new Mirror(spec), onLanded: () => 'secret', backstop: () => [['show', ['secret']]] })
  await say(stage, ['{show: secret} The secret. {dance: secret} Secret.'])
  stage.endTurn()
  stage.send('core.page', { path: 'secret' })
  stage.handle(resultEvent('c4', 'core.page', { detail: 'secret' }))
  stage.handle(pageEvent('s.set', { n: 'secret' }))
  stage.handle({ event: 'stage_hello', payload: { runtime: 'r', contract: 1, url: 'secret', title: 'secret' } })
  expect(logs.lines.filter(({ message: text }) => /secret/i.test(text)).length).toBeGreaterThan(8)
  expect(logs.lines.filter(({ level, message: text }) => level !== 'DEBUG' && /secret/i.test(text))).toEqual([])
})

describe('no line above DEBUG holds a word that the page chose', () => {
  const M = 'MARKER'
  const strange = new Move({ id: 'core.wait', verb: null, class: 'navigate' })
  /** The lines of what a page can cause, with the errors that go with them. */
  const above = (): string[] => logs.lines.filter(({ level }) => level !== 'DEBUG').map(({ level, message: text, error }) => `${level} ${text} ${errorText(error)}`)
  const deep = (levels: number): unknown => { let at: unknown = M; for (let i = 0; i < levels; i++) at = { [M]: at }; return at }

  test('whatever it sends, and wherever', () => {
    const { stage } = mirrored({ moves: [...MOVES, strange], onProgress: () => {}, onLanded: () => null })
    const bare = makeStage().stage
    const send = (event: string, payload: unknown): void => {
      const parsed = StagePageEvents.parse(message(event, payload))
      for (const each of [stage, bare]) each.handle(parsed)
    }
    const seen = (): string[] => above().map((line) => line.split(' ').slice(0, 3).join(' '))
    const refused = [{ arg: M, why: M, options: [M] }]
    for (const each of [stage, bare]) for (let i = 0; i < 6; i++) each.send('core.show', { i })

    send(M, { [M]: M })
    send('stage_hello', { runtime: M, contract: 2, url: M, title: M })
    send('stage_hello', { runtime: M, contract: 1, url: M, title: M })
    send('stage_hello', { runtime: M, contract: M })
    send('stage_event', { name: M, data: { [M]: M }, call_ref: M })
    send('stage_event', { name: 's.set', data: { [M]: M, n: 1, constructor: M, list: [M], inner: { to: M, [M]: M } }, call_ref: M })
    send('stage_progress', { call_ref: M, move: M, phase: 'loading' })
    send('stage_progress', { call_ref: 'c1', move: M, phase: 'loading' })
    send('stage_progress', { call_ref: 'c1', move: M, phase: M })
    for (const outcome of ['applied', 'partial', 'refused', 'failed', 'undone', 'unknown', M]) {
      for (const callRef of [M, 'c1', 'c2', 'c3', 'c4']) for (const moved of [true, false]) {
        send('stage_result', { call_ref: callRef, move: M, outcome, refused, moved })
        send('stage_result', { call_ref: callRef, move: M, outcome, refused, detail: M })
      }
    }
    // Late ones.
    for (const each of [stage, bare]) for (const callRef of ['c5', 'c6']) each.abandon(callRef)
    send('stage_result', { call_ref: 'c5', move: M, outcome: 'applied', refused, moved: true })
    send('stage_result', { call_ref: 'c5', move: M, outcome: 'applied', refused })
    send('stage_result', { call_ref: 'c6', move: M, outcome: 'applied', refused, detail: M })
    // Refused by the schema.
    for (const payload of [{ [M]: M }, { [M]: M, [`${M}2`]: M }, { [M]: deep(2_100) }, { data: deep(2_100), name: M }, { refused: [{ [M]: M }] }, { refused: { [M]: [M] } }, { call_ref: [M], move: { [M]: M }, outcome: M }, { ms: 2 ** 60, data: { [M]: 2 ** 60 } }, [M], M]) {
      for (const event of ['stage_result', 'stage_event', 'stage_progress', 'stage_hello']) send(event, payload)
    }

    expect(above().filter((line) => line.includes(M))).toEqual([])
    // It said something, and DEBUG has the words.
    expect(new Set(seen()).size).toBeGreaterThan(8)
    expect(logs.lines.filter(({ level, message: text }) => level === 'DEBUG' && text.includes(M)).length).toBeGreaterThan(40)
    expect(above()).toEqual(expect.arrayContaining([
      expect.stringContaining('refused arguments ['), expect.stringContaining('(late) refused arguments ['), expect.stringContaining('answered as another move'),
      expect.stringContaining('result for an unknown call'), expect.stringContaining('after it was answered'), expect.stringContaining('another contract'),
      expect.stringContaining('no such event'), expect.stringContaining('an event came with no mirror'), expect.stringContaining('moved on, after it expired'),
      expect.stringContaining('it has 2 fields that'), expect.stringContaining('no app event answers to what the app sent'),
      expect.stringContaining('a field that the event does not have is nested too deeply'),
    ]))
  })

  test.each([
    ['{n:{list}}', '1048576', '1048577', 'a width or a precision above the limit of 1,048,576 characters'],
    ['{n:.{list}}', '1048576', '1048577', 'a width or a precision above the limit of 1,048,576 characters'],
    // The word has 6 letters: 524,285 characters of padding, and 524,291 or one more.
    ['{n:524291}{n:{list}}', '524297', '524298', 'more padding in all than the limit of 1,048,576 characters'],
  ])('a note %s over a limit: the line names the event and the limit', (note, most, more, reason) => {
    const spec = loadSpec({
      stage: 1, id: 'x', slices: [{ id: 's', fields: [{ name: 'n' }, { name: 'list' }] }],
      events: [{ id: 's.set', slice: 's', note, react: 'speak', ask: note }],
    })
    const { stage } = makeStage({ mirror: new Mirror(spec) })
    const taken = stage.handle(pageEvent('s.set', { n: M, list: most })) as Folded
    // Not the texts themselves: a million characters in a failed test help nobody.
    expect([taken.note, taken.ask].map((text) => text?.includes(M))).toEqual([true, true])
    expect(lines('ERROR')).toEqual([])
    expect(stage.handle(pageEvent('s.set', { n: M, list: more }))).toMatchObject({ note: null, ask: null, changed: true, version: 2 })
    expect(lines('ERROR')).toEqual(['note', 'ask'].map((what) => `stage: s.set: its ${what} cannot be written: ${reason}`))
    expect(above().filter((line) => line.includes(M) || line.includes(more))).toEqual([])
  })

  test('any JSON with the word in every text and every key', () => {
    const { stage } = mirrored()
    const names = ['call_ref', 'move', 'outcome', 'refused', 'arg', 'why', 'options', 'ms', 'name', 'data', 'runtime', 'contract', 'n', 'list', 'inner', 'phase', 'by']
    const texts = fc.constantFrom(M, `${M}'"`, `c1 ${M}`)
    const { json } = fc.letrec<{ json: unknown }>((tie) => ({
      json: fc.oneof({ depthSize: 'small' }, texts, fc.integer(), fc.constantFrom(2 ** 60, NaN, null, true, 'applied', 'loading', 'c1', 's.set'),
        fc.array(tie('json'), { maxLength: 3 }), fc.dictionary(fc.oneof(fc.constantFrom(...names), fc.constantFrom(...names), texts), tie('json'), { maxKeys: 6 })),
    }))
    const events = fc.constantFrom('stage_result', 'stage_event', 'stage_progress', 'stage_hello', M)
    fc.assert(fc.property(events, json, (event, payload) => {
      stage.send('core.show', {})
      stage.handle(StagePageEvents.parse(message(event, payload)))
      stage.running().forEach(({ callRef }) => stage.abandon(callRef))
    }), { numRuns: 3_000, seed: 20261231 })
    expect(above().filter((line) => line.includes(M))).toEqual([])
  })
})

test.each([
  ['abc', 'Abc'], ['', ''], ['ßa', 'SSa'], ['ŉx', 'ʼNx'], ['ǆx', 'Ǆx'], ['ﬁsh', 'FIsh'], ['\u{10428}x', '\u{10400}x'], ['éa', 'Éa'], ['\ud83dx', '\ud83dx'],
  // Newer than the Unicode of Python 3.12.
  ['\u019bx', '\u019bx'], ['\u{10d70}x', '\u{10d70}x'],
])('a note that begins with %j begins with %j', (text, expected) => expect(capitalized(text)).toBe(expected))
