/**
 * Port of `unit/stage/test_landing.py`: when the page shows what a move did, the brain gets one line to say at
 * once, and the move no longer counts as slow.
 */
import { expect, test } from 'vitest'
import { landedAsk, LANDED_AFTER_RESULT_MS, LANDING_FLOOR_MS, LANDING_LINE_KEEP_MS, Move, type Landing } from '../../../src/stage/index.ts'
import { makeStage, rawCue, resultEvent } from '../../support/stage.ts'

const FILTER = new Move({ id: 'shop.filter', verb: null, class: 'reversible', args: ['size'] })
const CUE = new Move({ id: 'shop.cue', verb: 'filter', class: 'reversible', args: ['facet', 'value'] })
const ADD = new Move({ id: 'shop.add', verb: null, class: 'confirmed', args: ['path'] })

function make(line: string | null | ((landing: Landing) => string | null) = 'Here are 16.') {
  const asked: Landing[] = []
  const onLanded = (landing: Landing): string | null => {
    asked.push(landing)
    return typeof line === 'function' ? line(landing) : line
  }
  const { stage, clock } = makeStage({ moves: [FILTER, CUE, ADD], onLanded })
  const filter = (size: string): string => stage.send('shop.filter', { size }, { queue: false })
  return { stage, asked, clock, filter }
}

test('an event for the running move gives its line once', () => {
  const { stage, asked, clock, filter } = make()
  const callRef = filter('king')
  clock.ms += 4_300
  const event = { any: 'thing' }
  expect(stage.landed(['shop.filter', 'shop.cue'], { event })).toBe('Here are 16.')
  expect(asked).toEqual([{ move: FILTER, callRef, elapsedMs: 4_300, result: null, event, args: { size: 'king' }, cueArgs: [] }])
  expect(asked[0]!.event).toBe(event)
  expect(stage.landed('shop.filter', { event })).toBeNull()
  expect(asked).toHaveLength(1)
  // It waits for the next time the brain may speak, then it is gone.
  expect(stage.linesWaiting).toBe(true)
  expect(stage.takeLines()).toEqual(['Here are 16.'])
  expect([stage.takeLines(), stage.linesWaiting]).toEqual([[], false])
})

test('no line for a move that is not running', () => {
  const { stage, asked } = make()
  expect(stage.landed('shop.filter', { event: {} })).toBeNull()
  expect(asked).toEqual([])
})

test('a shown move gets no holding line and its result adds nothing', () => {
  const { stage, asked, clock, filter } = make()
  const ref = filter('king')
  stage.landed('shop.filter', { event: {} })
  clock.ms += 15_000 // past the holding time, within the result's
  expect(stage.holding(6_000)).toEqual([])
  expect(stage.running()).toMatchObject([{ shown: true }])
  expect(stage.handle(resultEvent(ref, 'shop.filter'))).not.toBeNull()
  expect(stage.shown(ref)).toBe(true)
  expect(asked).toHaveLength(1)
})

test('an event that does not fit the move is not its landing', () => {
  const { stage, asked, filter } = make()
  const ref = filter('king')
  // The page shows the listing without the filter first: not the filter's effect.
  const fits = (size: string | null) => ({ args }: Landing): boolean => size !== null && size.toLowerCase() === args!['size']
  expect(stage.landed('shop.filter', { event: {}, fits: fits(null) })).toBeNull()
  expect(asked).toEqual([])
  expect(stage.running()[0]!.shown).toBe(false)
  expect(stage.landed('shop.filter', { event: {}, fits: fits('King') })).toBe('Here are 16.')
  expect(asked[0]!.callRef).toBe(ref)
  // A cue's landing carries its arguments as sent.
  const cue = stage.cue(rawCue('filter', ['tamano', 'King']))
  stage.landed('shop.cue', { event: {}, fits: ({ cueArgs, args }) => args === null && cueArgs.join() === 'tamano,King' })
  expect(asked.at(-1)!.callRef).toBe(cue)
})

test('a result with no line from the brain is only answered', () => {
  const { stage, asked } = make(null)
  const ref = stage.send('shop.add', { path: '/x.html' }, { queue: false })
  stage.handle(resultEvent(ref, 'shop.add'))
  expect(asked).toHaveLength(1)
  expect(stage.shown(ref)).toBe(false)
})

test('an applied result is a landing when no event came first', () => {
  const { stage, asked } = make('Done.')
  const ref = stage.send('shop.add', { path: '/x.html' }, { queue: false })
  stage.handle(resultEvent(ref, 'shop.add', { detail: 'added' }))
  expect(asked).toMatchObject([{ result: { detail: 'added' }, event: null }])
  expect(stage.takeLines()).toEqual(['Done.'])
  expect(stage.shown(ref)).toBe(true)
})

test('a failed or partial result is no landing', () => {
  const { stage, asked, filter } = make()
  const refs = [filter('king'), filter('queen')]
  stage.handle(resultEvent(refs[0]!, 'shop.filter', { outcome: 'failed' }))
  stage.handle(resultEvent(refs[1]!, 'shop.filter', { outcome: 'partial' }))
  expect(asked).toEqual([])
  expect(refs.map((ref) => stage.shown(ref))).toEqual([false, false])
})

test('a cue lands too', () => {
  const { stage, asked } = make()
  expect(stage.cue(rawCue('filter', ['Tamaño', 'King']))).toBe('c1')
  expect(stage.landed(['shop.filter', 'shop.cue'], { event: {} })).toBe('Here are 16.')
  expect(asked[0]!.move).toBe(CUE)
})

test('no line from the brain keeps nothing', () => {
  const { stage, asked, filter } = make(null)
  filter('king')
  expect(stage.landed('shop.filter', { event: {} })).toBeNull()
  expect(asked).toHaveLength(1)
  expect(stage.takeLines()).toEqual([])
  // Shown all the same: no holding line for it.
  expect(stage.running()[0]!.shown).toBe(true)
})

test('an old line is let go', () => {
  expect(LANDING_LINE_KEEP_MS).toBe(8_000) // Python's
  for (const [wait, expected] of [[LANDING_LINE_KEEP_MS, ['Here are 16.']], [LANDING_LINE_KEEP_MS + 1, []]] as const) {
    const { stage, clock, filter } = make()
    filter('king')
    stage.landed('shop.filter', { event: {} })
    clock.ms += wait
    expect(stage.takeLines()).toEqual(expected)
  }
})

test('the newest running move is the one shown', () => {
  const { stage, asked, clock } = make()
  const first = stage.cue(rawCue('filter', ['Tamaño', 'King']))
  clock.ms += 1_000
  const second = stage.cue(rawCue('filter', ['Color', 'Blanco']))
  stage.landed('shop.cue', { event: {} })
  stage.landed('shop.cue', { event: {}, callRef: first })
  expect(asked.map(({ callRef }) => callRef)).toEqual([second, first])
})

test('of two sent in the same instant, the first is the one shown', () => {
  const { stage, asked } = make()
  const [first] = [stage.cue(rawCue('filter', ['a', 'b'])), stage.cue(rawCue('filter', ['c', 'd']))]
  stage.landed('shop.cue')
  expect(asked[0]!.callRef).toBe(first)
})

test('the ask after a landing line never repeats it', () => {
  expect(landedAsk('Here are 16.')).toContain('"Here are 16."')
  expect(landedAsk('x')).toContain('at most one short sentence')
})

test('an event just behind its applied result is still its landing', () => {
  const { stage, asked, clock, filter } = make(({ result }) => (result === null ? 'Here are 16.' : null))
  const events = (): number => asked.filter(({ result }) => result === null).length
  let ref = filter('king')
  // The page answered a moment before the event that shows it.
  stage.handle(resultEvent(ref, 'shop.filter'))
  expect(stage.shown(ref)).toBe(false)
  clock.ms += LANDED_AFTER_RESULT_MS
  expect(stage.landed('shop.filter', { event: {} })).toBe('Here are 16.')
  expect(stage.shown(ref)).toBe(true)
  expect(stage.landed('shop.filter', { event: {} })).toBeNull()
  // Long after its result, an event is the visitor's, not this move's. After a failure, always.
  ref = filter('queen')
  stage.handle(resultEvent(ref, 'shop.filter'))
  stage.handle(resultEvent(filter('twin'), 'shop.filter', { outcome: 'failed' }))
  clock.ms += LANDED_AFTER_RESULT_MS + 1
  expect(stage.landed('shop.filter', { event: {} })).toBeNull()
  expect(events()).toBe(1)
  stage.handle(resultEvent(filter('twin'), 'shop.filter', { outcome: 'partial' }))
  expect(stage.landed('shop.filter', { event: {} })).toBeNull()
})

test('the shortest time for a landing is that of Python', () => {
  expect(LANDING_FLOOR_MS).toBe(300)
})
