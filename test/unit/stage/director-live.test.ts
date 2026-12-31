/**
 * Port of `unit/stage/test_director_live.py`: a result after `unknown` corrects it, expiry is on time, progress keeps
 * a slow move alive, a cue that was dropped leaves its sentence to the backstop, and every decision is in the log.
 */
import { afterEach, beforeEach, expect, test } from 'vitest'
import {
  CUE_WAIT_MS, FINISHED_KEEP_MS, HOLDING_LINE_MS, Move, Stage, StagePageEvents, type AutoCues, type RawCue, type StageProgress,
  type StageResult,
} from '../../../src/stage/index.ts'
import { captureLogs } from '../../support/session.ts'
import { cuesOf, makeStage, message, MOVES, progressEvent, rawCue, resultEvent, say } from '../../support/stage.ts'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => void (logs = captureLogs()))
afterEach(() => logs.stop())
const logged = (): string => logs.lines.map(({ level, message: text }) => `${level} ${text}`).join('\n')

class Over extends Error {}

test('a result after unknown comes back late once', () => {
  const { stage, clock } = makeStage()
  expect(stage.send('shop.filter', { facet: 'brand', value: 'King' })).toBe('c1')
  clock.ms += 21_000
  expect(stage.expire()).toMatchObject([{ outcome: 'unknown', late: false }])
  clock.ms += 5_000
  const late = stage.handle(resultEvent('c1', 'shop.filter', { detail: 'King applied; 8 products' }))
  expect(late).toMatchObject({ late: true, outcome: 'applied', detail: 'King applied; 8 products' })
  expect(stage.handle(resultEvent('c1', 'shop.filter'))).toBeNull()
})

test('an interim after unknown does not use up the correction', () => {
  const { stage, clock } = makeStage()
  stage.send('core.page', { path: '/rooms' })
  clock.ms += 26_000
  expect(stage.expire()).toHaveLength(1)
  expect(stage.handle(resultEvent('c1', 'core.page', { moved: true }))).toMatchObject({ late: true, moved: true })
  expect(stage.handle(resultEvent('c1', 'site.arrive', { detail: 'opened /rooms' }))).toMatchObject({ late: true, move: 'core.page' })
})

test('finished moves are forgotten after a minute', () => {
  const { stage, clock } = makeStage()
  for (const [wait, expected] of [[FINISHED_KEEP_MS, { late: true }], [FINISHED_KEEP_MS + 1, null]] as const) {
    const ref = stage.send('core.show', { target: 'Rooms' }, { queue: false })
    clock.ms += 11_000
    expect(stage.expire()).toHaveLength(1)
    clock.ms += wait
    const got = stage.handle(resultEvent(ref, 'core.show'))
    if (expected === null) expect(got).toBeNull()
    else expect(got).toMatchObject(expected)
  }
})

test('the next deadline is the earliest in flight', () => {
  const { stage, clock } = makeStage()
  expect(stage.nextDeadlineMs()).toBeNull()
  stage.send('core.page', { path: '/rooms' })
  stage.send('core.show', { target: 'Rooms' })
  expect(stage.nextDeadlineMs()).toBe(clock.ms + 10_000)
  stage.handle(resultEvent('c2', 'core.show'))
  expect(stage.nextDeadlineMs()).toBe(clock.ms + 25_000)
})

test('watch expires each move as it falls due', async () => {
  const { stage, clock } = makeStage()
  stage.send('core.show', { target: 'Rooms' })
  const waits: number[] = []
  const expired: StageResult[] = []
  const sleep = async (ms: number): Promise<void> => {
    waits.push(ms)
    clock.ms += ms
    if (expired.length > 0) throw new Over()
  }
  await expect(stage.watch(async (result) => void expired.push(result), { pollMs: 250, sleep })).rejects.toThrow(Over)
  expect(expired.map(({ callRef }) => callRef)).toEqual(['c1'])
  // It looked every quarter of a second.
  expect(Math.max(...waits)).toBe(250)
  expect(waits).toHaveLength(41)
})

test('watch takes a plain callback too', async () => {
  const { stage, clock } = makeStage()
  stage.send('core.show', { target: 'Rooms' })
  const expired: StageResult[] = []
  const sleep = async (): Promise<void> => {
    clock.ms += 10_000
    if (expired.length > 0) throw new Over()
  }
  await expect(stage.watch((result) => void expired.push(result), { sleep })).rejects.toThrow(Over)
  expect(expired).toHaveLength(1)
})

test('progress extends the deadline and comes back', () => {
  const told: StageProgress[] = []
  const { stage, clock } = makeStage({ onProgress: (progress) => void told.push(progress) })
  stage.send('shop.filter', { facet: 'brand', value: 'King' })
  clock.ms += 15_000
  const progress = stage.handle(progressEvent('c1', 'shop.filter', 'waiting_site', 15_000))
  expect(progress).toMatchObject({ phase: 'waiting_site' })
  expect(told).toEqual([progress])
  clock.ms += 15_000
  expect(stage.expire()).toEqual([])
  expect(stage.running()).toMatchObject([{ callRef: 'c1', phase: 'waiting_site', elapsedMs: 30_000 }])
  clock.ms += 6_000
  expect(stage.expire()).toMatchObject([{ outcome: 'unknown' }])
  // A progress for a move that no longer runs is nothing.
  expect(stage.handle(progressEvent('c1', 'shop.filter', 'acting'))).toBeNull()
})

test("progress never shortens a cue's deadline", () => {
  const { stage, clock } = makeStage()
  expect(stage.cue(rawCue('show', ['Rooms'], { at: 'Our rooms' }))).toBe('c1')
  stage.handle(progressEvent('c1', 'core.show', 'queued'))
  clock.ms += CUE_WAIT_MS
  expect(stage.expire()).toEqual([])
})

test('holding hands out slow reversible and confirmed moves once', () => {
  const { stage, clock } = makeStage()
  stage.send('core.show', { target: 'Rooms' })
  stage.send('cart.add', { product: 'p1' })
  clock.ms += HOLDING_LINE_MS - 1_000
  expect(stage.holding()).toEqual([])
  clock.ms += 1_500
  expect(stage.holding()).toMatchObject([{ move: { id: 'cart.add' }, elapsedMs: HOLDING_LINE_MS + 500 }])
  expect(stage.holding()).toEqual([])
})

test('the page events parse progress', () => {
  const payload = { call_ref: 'c1', move: 'core.page', phase: 'loading', ms: 300 }
  expect(StagePageEvents.parse(message('stage_progress', payload))).toEqual(progressEvent('c1', 'core.page', 'loading', 300))
})

test('a result without telemetry still parses', () => {
  const payload = { call_ref: 'c1', move: 'm', outcome: 'applied', refused: [], moved: false }
  expect(StagePageEvents.parse(message('stage_result', payload))).toEqual(resultEvent('c1', 'm'))
})

test("an unresolved cue of the model's does not silence the backstop", async () => {
  const offered: Parameters<AutoCues>[2][] = []
  const resolved: (readonly string[])[] = []
  const drops: [string | undefined, string][] = []
  const { stage, sent } = makeStage({
    backstop: (_sentence, _index, placed) => {
      offered.push(placed)
      return placed.length > 0 ? [] : [['show', ['Spa']]]
    },
    resolve: (_, args) => {
      resolved.push(args)
      return args[0] === 'Nowhere' ? null : args.map((arg) => arg.toUpperCase())
    },
    onDrop: (cue, why) => void drops.push([cue.args[0], why]),
  })
  await say(stage, ['{show: Nowhere} The spa opens at nine. {show: Rooms} Rooms are upstairs.'])
  expect(offered).toEqual([[], [['show', ['ROOMS']]]])
  expect(drops).toEqual([['Nowhere', 'unresolved']])
  expect(cuesOf(sent)).toMatchObject([
    { args: ['SPA'], at: 'The spa opens at nine. Rooms are' },
    { args: ['ROOMS'], at: 'Rooms are upstairs.' },
  ])
  // Each once: the model's at the end of its sentence, the backstop's when sent.
  expect(resolved.sort()).toEqual([['Nowhere'], ['Rooms'], ['Spa']])
})

test('a resolved cue keeps what the model wrote', async () => {
  const seen: RawCue[] = []
  class Watching extends Stage {
    override cue(cue: RawCue): string | null {
      seen.push(cue)
      return super.cue(cue)
    }
  }
  const filter = new Move({ id: 'shop.filter', verb: 'filter', class: 'reversible', args: ['facet', 'value', 'path'] })
  const { stage, sent } = makeStage({
    moves: [MOVES[0], MOVES[1], filter],
    resolve: (_, args) => (args[0] === 'Tamaño' ? ['tamano', 'King', '/12-sabanas'] : args),
    backstop: () => [],
  }, Watching)
  await say(stage, ['{filter: Tamaño | king} First, the king size ones. Then the rest.'])
  expect(seen).toMatchObject([{ args: ['Tamaño', 'king'], resolved: ['tamano', 'King', '/12-sabanas'] }])
  expect(cuesOf(sent)).toMatchObject([{ args: ['tamano', 'King', '/12-sabanas'] }])
  expect(logged()).toContain('DEBUG stage: c1 cue {filter: Tamaño | king} as shop.filter')
})

test('a backstop rings each place that a sentence names, in order', async () => {
  const names = ['Janca', 'Quechua', 'Suni', 'Puna']
  const { stage, sent } = makeStage({
    backstop: (sentence) => names.filter((name) => sentence.includes(name)).map((name) => ['show', [name], sentence.indexOf(name)]),
  })
  await say(stage, ['The zones are Janca, then Quechua and Suni, and last of all Puna up high.'])
  const cues = cuesOf(sent)
  expect(cues.map(({ args }) => args[0])).toEqual(names)
  expect(cues.map(({ at }) => at.split(' ')[0])).toEqual(['Janca,', 'Quechua', 'Suni,', 'Puna'])
  expect(cues.map(({ before }) => before)).toEqual(cues.map(({ before }) => before).sort((a, b) => a - b))
})

test('every cue, drop, backstop and result is logged', async () => {
  const { stage } = makeStage({
    backstop: (sentence, _index, placed) => (placed.length > 0 || !sentence.includes('spa') ? [] : [['show', ['Spa']]]),
    resolve: (_, args) => (args[0] === 'Nowhere' ? null : args),
  })
  await say(stage, ['{show: Rooms} Rooms are upstairs. {show: Nowhere} Hello there. The spa is open.'])
  stage.handle(resultEvent('c1', 'core.show', { fired: 'anchor', receivedMs: 900, lagMs: 120 }))
  // What was said is at DEBUG in Node, with the same words.
  for (const line of [
    "DEBUG stage: c1 cue {show: Rooms} as core.show ['Rooms'] at",
    "'Rooms are upstairs.'",
    'DEBUG stage: dropped {show: Nowhere} (unresolved)',
    'backstop sentence 0: none (the model placed show)',
    'backstop sentence 1: none (nothing fits)',
    'backstop sentence 2: added {show: Spa}',
    'INFO stage: c1 core.show -> applied [0 ms acting; anchor; received 900, lag 120 ms; sent to answered 0 ms]',
  ]) expect(logged()).toContain(line)
})
