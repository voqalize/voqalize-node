/** Port of `unit/stage/test_director.py`: cues out of a turn, tool moves one at a time, one final result for each. */
import { describe, expect, test } from 'vitest'
import {
  CUE_WAIT_MS, Move, Refused, RESULT_TIMEOUTS_MS, STAGE_CONTRACT, StageCue, StageMove, StagePageEvents, type RawCue,
} from '../../../src/stage/index.ts'
import { captureLogs } from '../../support/session.ts'
import { cuesOf, makeStage, message, MOVES, resultEvent, say } from '../../support/stage.ts'

function refusal(send: () => unknown): Refused {
  try {
    send()
  } catch (error) {
    if (error instanceof Refused) return error
    throw error
  }
  throw new Error('it was sent')
}

describe('tool moves', () => {
  test('a look move is sent at once and never blocks', () => {
    const { stage, sent } = makeStage()
    expect(stage.send('core.show', { target: 'Rooms' })).toBe('c1')
    expect(stage.send('core.show', { target: 'Rooms' })).toBe('c2')
    expect(stage.busy).toBeNull()
    expect(sent).toEqual(['c1', 'c2'].map((callRef) => StageMove({ callRef, move: 'core.show', args: { target: 'Rooms' } })))
  })

  test('serial moves go one at a time and the queued one follows', () => {
    const { stage, sent } = makeStage()
    expect(stage.send('core.page', { path: '/rooms' })).toBe('c1')
    expect(stage.busy).toBe('core.page')
    expect(stage.send('cart.add', { product: 'p1' }, { when: 'quiet' })).toBeNull()
    expect([stage.queued, sent.length]).toEqual(['cart.add', 1])
    // A newer move replaces the queued one.
    expect(stage.send('shop.filter', { facet: 'size', value: 'L' })).toBeNull()
    expect(stage.queued).toBe('shop.filter')
    expect(stage.handle(resultEvent('c1', 'core.page', { detail: 'Rooms open' }))).toMatchObject({ detail: 'Rooms open' })
    expect(sent.at(-1)).toEqual(StageMove({ callRef: 'c2', move: 'shop.filter', args: { facet: 'size', value: 'L' } }))
    expect([stage.busy, stage.queued]).toEqual(['shop.filter', null])
  })

  test('a queued move keeps its when', () => {
    const { stage, sent } = makeStage()
    stage.send('core.page', { path: '/rooms' })
    stage.send('cart.add', { product: 'p1' }, { when: 'quiet' })
    stage.handle(resultEvent('c1', 'core.page', { outcome: 'partial' }))
    expect(sent.at(-1)).toMatchObject({ move: 'cart.add', when: 'quiet' })
  })

  test('an identical repeat is refused', () => {
    const { stage } = makeStage()
    stage.send('core.page', { path: '/rooms' })
    expect(refusal(() => stage.send('core.page', { path: '/rooms' }))).toMatchObject({ why: 'running', callRef: 'c1' })
    stage.send('cart.add', { product: 'p1' })
    expect(refusal(() => stage.send('cart.add', { product: 'p1' }))).toMatchObject({ why: 'queued', callRef: null })
    // Different arguments are a different move.
    expect(stage.send('core.page', { path: '/spa' })).toBeNull()
  })

  test('an unknown move throws', () => {
    expect(() => makeStage().stage.send('core.nope', {})).toThrow(new RangeError("no move 'core.nope'"))
  })

  test('the queued move is dropped when the running one did not land', () => {
    const { stage, sent } = makeStage()
    stage.send('core.page', { path: '/rooms' })
    stage.send('cart.add', { product: 'p1' })
    expect(stage.handle(resultEvent('c1', 'core.page', { outcome: 'failed', detail: 'no such page' }))).toMatchObject({
      outcome: 'failed',
      detail: 'no such page (so cart.add, asked for while it ran, was not sent)',
    })
    expect([sent.length, stage.busy, stage.queued]).toEqual([1, null, null])
  })

  test('results are deduplicated', () => {
    const { stage } = makeStage()
    stage.send('core.show', { target: 'Rooms' })
    expect(stage.handle(resultEvent('c1', 'core.show'))).not.toBeNull()
    expect(stage.handle(resultEvent('c1', 'core.show'))).toBeNull()
    expect(stage.handle(resultEvent('c99', 'core.show'))).toBeNull()
    expect(stage.moveOf('c1')).toBe(MOVES[0])
  })

  test('a moved result is interim', () => {
    const { stage, clock } = makeStage()
    stage.send('core.page', { path: '/rooms' })
    clock.ms += 15_000
    expect(stage.handle(resultEvent('c1', 'core.page', { moved: true }))).toMatchObject({ moved: true })
    expect(stage.busy).toBe('core.page')
    clock.ms += 15_000 // 30 s after sending, 15 after it moved: still in time.
    expect(stage.expire()).toEqual([])
    expect(stage.handle(resultEvent('c1', 'core.page'))).toMatchObject({ moved: false })
    expect(stage.busy).toBeNull()
  })

  test('expire reports unknown and frees the queue', () => {
    const { stage, sent, clock } = makeStage({ resultTimeoutMs: 20_000 })
    stage.send('core.page', { path: '/rooms' })
    stage.send('cart.add', { product: 'p1' })
    clock.ms += 19_900
    expect(stage.expire()).toEqual([])
    clock.ms += 200
    expect(stage.busy).toBeNull()
    expect(stage.expire()).toMatchObject([
      { type: 'stageResult', callRef: 'c1', move: 'core.page', outcome: 'unknown', detail: expect.stringContaining('cart.add') },
    ])
    expect([stage.queued, sent.length]).toEqual([null, 1])
    // The answer that comes after corrects the unknown once, and sends nothing that was dropped.
    expect(stage.handle(resultEvent('c1', 'core.page', { detail: 'Rooms open' }))).toMatchObject({ late: true, outcome: 'applied' })
    expect(sent.length).toBe(1)
    expect(stage.handle(resultEvent('c1', 'core.page'))).toBeNull()
  })
})

describe('an app with its own action runner', () => {
  test('unqueued moves are sent now, even behind a running serial move', () => {
    const { stage, sent } = makeStage()
    expect(stage.send('core.page', { path: '/rooms' })).toBe('c1')
    expect(stage.send('cart.add', { product: 'p1' }, { queue: false })).toBe('c2')
    // The very move that is running: sent again, never refused.
    expect(stage.send('cart.add', { product: 'p1' }, { queue: false })).toBe('c3')
    expect(stage.queued).toBeNull()
    expect(sent.map(({ callRef }) => callRef)).toEqual(['c1', 'c2', 'c3'])
    expect(stage.running().map(({ callRef }) => callRef)).toEqual(['c1', 'c2', 'c3'])
  })

  test('an unqueued serial move holds the queue like any running move', () => {
    const { stage, sent } = makeStage()
    stage.send('core.page', { path: '/rooms' })
    stage.send('cart.add', { product: 'p1' }, { queue: false })
    expect(stage.busy).toBe('cart.add')
    refusal(() => stage.send('cart.add', { product: 'p1' }))
    expect(stage.send('shop.filter', { facet: 'size', value: 'L' })).toBeNull()
    expect(stage.queued).toBe('shop.filter')
    // The move it overtook lands: still answered, but it no longer holds the queue.
    expect(stage.handle(resultEvent('c1', 'core.page'))).toMatchObject({ outcome: 'applied' })
    expect([sent.length, stage.queued]).toEqual([2, 'shop.filter'])
    expect(stage.handle(resultEvent('c2', 'cart.add'))).not.toBeNull()
    expect(sent.at(-1)).toEqual(StageMove({ callRef: 'c3', move: 'shop.filter', args: { facet: 'size', value: 'L' } }))
  })

  test('an unqueued move is timed and answered like any other', () => {
    const { stage, clock } = makeStage({ resultTimeoutMs: 20_000 })
    let ref: string = stage.send('shop.filter', { facet: 'size', value: 'L' }, { queue: false })
    expect(stage.handle(resultEvent(ref, 'shop.filter', { detail: '8 products' }))).toMatchObject({ detail: '8 products' })
    expect(stage.running()).toEqual([])
    ref = stage.send('shop.filter', { facet: 'size', value: 'M' }, { queue: false })
    clock.ms += 20_100
    expect(stage.expire()).toMatchObject([{ callRef: ref, outcome: 'unknown' }])
  })

  test("an unqueued move keeps the turn's promise", async () => {
    const told: string[] = []
    const claimed = new Move({ id: 'cart.add', verb: null, class: 'confirmed', args: ['product'], claims: ['adding it'] })
    const { stage } = makeStage({ moves: [...MOVES.slice(0, 3), claimed], onUnkept: (move) => void told.push(move.id) })
    const said = "I'm adding it to your cart."
    await say(stage, [said])
    stage.handle(resultEvent(stage.send('cart.add', { product: 'p1' }, { queue: false }), 'cart.add'))
    expect([stage.endTurn(), told]).toEqual([[], []])
    // The same words in a turn that sends nothing are a promise not kept.
    await say(stage, [said])
    expect(stage.endTurn().map(({ move }) => move.id)).toEqual(['cart.add'])
    expect(told).toEqual(['cart.add'])
  })

  test('abandon reports unknown now, and the answer after comes back late', () => {
    const { stage, sent } = makeStage()
    const ref = stage.send('core.page', { path: '/rooms' }, { queue: false })
    stage.send('cart.add', { product: 'p1' })
    expect(stage.queued).toBe('cart.add')
    expect(stage.abandon(ref, "the app's runner timed out")).toMatchObject({
      callRef: ref,
      move: 'core.page',
      outcome: 'unknown',
      detail: "the app's runner timed out (so cart.add, asked for while it ran, was not sent)",
    })
    expect([stage.busy, stage.queued, sent.length]).toEqual([null, null, 1])
    expect(stage.handle(resultEvent(ref, 'core.page', { detail: 'Rooms open' }))).toMatchObject({ late: true, outcome: 'applied' })
    expect(stage.handle(resultEvent(ref, 'core.page'))).toBeNull()
  })

  test('abandon without a detail says that the app stopped waiting', () => {
    const { stage } = makeStage()
    for (const detail of [undefined, null, '']) {
      expect(stage.abandon(stage.send('core.show', {}, { queue: false }), detail)?.detail).toBe('the app stopped waiting for it')
    }
  })

  test('abandon of a move not in flight is null', () => {
    const { stage, clock } = makeStage({ resultTimeoutMs: 20_000 })
    expect(stage.abandon('c99')).toBeNull()
    const answered = stage.send('core.show', { target: 'Rooms' }, { queue: false })
    stage.handle(resultEvent(answered, 'core.show'))
    expect(stage.abandon(answered)).toBeNull()
    const expired = stage.send('core.show', { target: 'Spa' }, { queue: false })
    clock.ms += 20_100
    expect(stage.expire()).toHaveLength(1)
    expect(stage.abandon(expired)).toBeNull()
    const abandoned = stage.send('core.show', { target: 'Bar' }, { queue: false })
    expect(stage.abandon(abandoned)).not.toBeNull()
    expect(stage.abandon(abandoned)).toBeNull()
  })

  test('abandon leaves every other move in flight', () => {
    const { stage, clock } = makeStage({ resultTimeoutMs: 20_000 })
    const a = stage.send('core.show', { target: 'Rooms' }, { queue: false })
    const b = stage.send('core.page', { path: '/rooms' }, { queue: false })
    clock.ms += 25_000 // both overdue
    expect(stage.abandon(a)?.callRef).toBe(a)
    expect(stage.running().map(({ callRef }) => callRef)).toEqual([b])
    expect(stage.busy).toBeNull() // past its time, but still for `expire` to report
    expect(stage.expire()).toMatchObject([{ callRef: b, detail: 'the page did not answer in time' }])
  })
})

test('times in the log are rounded as in Python: a half goes to the even number', () => {
  const logs = captureLogs()
  const { stage, clock } = makeStage()
  for (const ms of [0.5, 1.5, 2.5, 2.6, -0.5, -0.6]) {
    stage.send('core.show', {})
    clock.ms += ms
    stage.landed('core.show')
    clock.ms = 100_000
  }
  logs.stop()
  const shown = logs.lines.flatMap(({ message: text }) => /at (-?\d+) ms/.exec(text)?.[1] ?? [])
  expect(shown).toEqual(['0', '2', '2', '3', '-0', '-1'])
})

test('the kind of event that showed a move is in the log, and never a word that the page wrote', () => {
  const logs = captureLogs()
  const { stage } = makeStage()
  class Shown { rows = 1 }
  const bare = Object.assign(Object.create(null) as object, { a: 1 })
  for (const event of [JSON.parse('{"constructor":{"name":"SECRET 4111"}}'), JSON.parse('{"__proto__":{"constructor":{"name":"SECRET"}}}'), bare, new Shown(), {}, [1], 'SECRET', 1.5, true]) {
    stage.send('core.show', {})
    stage.landed('core.show', { event })
  }
  logs.stop()
  expect(logs.lines.flatMap(({ message: text }) => /shown on the page at .* \((.*)\)$/.exec(text)?.[1] ?? []))
    .toEqual(['dict', 'dict', 'dict', 'Shown', 'dict', 'list', 'str', 'float', 'bool'])
  expect(logs.lines.filter(({ level, message: text }) => level !== 'DEBUG' && text.includes('SECRET'))).toEqual([])
})

describe('hello', () => {
  test('is kept, and is not a result', () => {
    const { stage } = makeStage()
    const hello = { runtime: 'test', contract: STAGE_CONTRACT, url: 'https://x.test/', title: '' }
    expect(stage.hello).toBeNull()
    expect(stage.handle({ event: 'stage_hello', payload: hello })).toBeNull()
    expect(stage.hello).toEqual(hello)
  })

  test('with no title and no query parses and is kept', () => {
    const url = 'https://x.test/orders'
    const parsed = StagePageEvents.parse(message('stage_hello', { runtime: '@voqalize/stage', contract: STAGE_CONTRACT, url }))
    const { stage } = makeStage()
    expect(stage.handle(parsed)).toBeNull()
    expect(stage.hello).toEqual({ runtime: '@voqalize/stage', contract: STAGE_CONTRACT, url, title: '' })
    expect(StagePageEvents.parse(message('stage_hello', { runtime: 'x', contract: 1 }))?.payload).toMatchObject({ url: '', title: '' })
  })
})

describe('cues', () => {
  test('are taken out of the speech and sent with fresh ids', async () => {
    const { stage, sent } = makeStage({ resolve: (_, args) => (args[0] === 'Nowhere' ? null : args.map((arg) => arg.toUpperCase())) })
    const { text, kinds } = await say(
      stage,
      ['{show: Rooms} Our rooms look ', 'out on the bay. {show: Nowhere} Truly. {filter: size|L}'],
      ['{page: /spa} The spa is next door.'],
    )
    expect(text).toBe(' Our rooms look out on the bay. Truly.  The spa is next door.')
    expect(kinds).toEqual(['speechStart', 'speechEnd', 'speechStart', 'speechEnd'])
    expect(sent).toEqual([
      StageCue({ callRef: 'c1', move: 'core.show', verb: 'show', args: ['ROOMS'], at: 'Our rooms look', before: 0 }),
      StageCue({ callRef: 'c2', move: 'shop.filter', verb: 'filter', args: ['SIZE', 'L'], at: '', before: 39 }),
      StageCue({ callRef: 'c3', move: 'core.page', verb: 'page', args: ['/SPA'], at: 'The spa is next', before: 0, unit: 1 }),
    ])
    // Answered like any move, but they never block a tool.
    expect(stage.busy).toBeNull()
    expect(stage.handle(resultEvent('c1', 'core.show'))).not.toBeNull()
  })

  test('a cue with more arguments than its move is dropped', async () => {
    const { stage, sent } = makeStage()
    expect((await say(stage, ['{show: a|b} Hi.'])).text).toBe(' Hi.')
    expect(sent).toEqual([])
  })

  test("a cue expires after the page's wait and the timeout", async () => {
    const { stage, clock } = makeStage({ resultTimeoutMs: 20_000 })
    await say(stage, ['{show: Rooms} Hi.'])
    clock.ms += CUE_WAIT_MS + 19_000
    expect(stage.expire()).toEqual([])
    clock.ms += 2_000
    expect(stage.expire()).toMatchObject([{ outcome: 'unknown' }])
  })

  test('the backstop reaches the parser', async () => {
    const { stage, sent } = makeStage({ backstop: (_sentence, _index, placed) => (placed.length > 0 ? [] : [['show', ['Spa']]]) })
    await say(stage, ['The spa opens at nine.'])
    expect(sent).toMatchObject([{ args: ['Spa'], at: 'The spa opens at nine.' }])
  })

  test('every dropped cue is told with why', async () => {
    const drops: [RawCue['verb'], RawCue['args'], string][] = []
    const { stage, sent } = makeStage({
      resolve: (_, args) => (args[0] === 'Nowhere' ? null : args),
      onDrop: (cue, why) => void drops.push([cue.verb, cue.args, why]),
    })
    const { text } = await say(stage, ['{show: Nowhere} One. {dance: now} Two. {show: a|b} Three. {show: Rooms} Four.'])
    expect(text).not.toContain('dance')
    expect(drops.sort()).toEqual([
      ['dance', ['now'], 'unknown_verb'],
      ['show', ['Nowhere'], 'unresolved'],
      ['show', ['a', 'b'], 'too_many_args'],
    ])
    expect(cuesOf(sent).map(({ args }) => args)).toEqual([['Rooms']])
  })
})

describe('timeouts, and moves that are carried on', () => {
  test('the default timeouts go by class', () => {
    const { stage, clock } = makeStage()
    stage.send('core.show', { target: 'Rooms' })
    stage.send('core.page', { path: '/rooms' })
    clock.ms += RESULT_TIMEOUTS_MS.look + 100
    expect(stage.expire()).toMatchObject([{ move: 'core.show' }])
    clock.ms += RESULT_TIMEOUTS_MS.navigate - RESULT_TIMEOUTS_MS.look
    expect(stage.expire()).toMatchObject([{ move: 'core.page' }])
  })

  test('a mapping changes some classes and keeps the rest', () => {
    const { stage } = makeStage({ resultTimeoutMs: { confirmed: 45_000 } })
    const classes = ['look', 'navigate', 'reversible', 'confirmed'] as const
    expect(classes.map((each) => stage.timeoutMs(each))).toEqual([10_000, 25_000, 20_000, 45_000])
    const flat = makeStage({ resultTimeoutMs: 12_000 }).stage
    expect(classes.map((each) => flat.timeoutMs(each))).toEqual([12_000, 12_000, 12_000, 12_000])
  })

  test('a carried move is answered under its own id', () => {
    const { stage, clock } = makeStage()
    expect(stage.send('core.page', { path: '/rooms' })).toBe('c1')
    // The page went on to the next one: interim, its time started again.
    clock.ms += 20_000
    expect(stage.handle(resultEvent('c1', 'core.page', { moved: true }))).not.toBeNull()
    clock.ms += 20_000
    expect(stage.expire()).toEqual([])
    // The next page finished it with a performer of its own.
    expect(stage.handle(resultEvent('c1', 'site.arrive', { detail: 'opened /rooms' }))).toMatchObject({ move: 'core.page' })
    expect(stage.busy).toBeNull()
  })
})
