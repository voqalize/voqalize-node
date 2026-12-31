/**
 * Port of `unit/stage/test_promises.py`: a turn that says a move is happening and never makes it is told once, at the
 * end of the turn. First what is about one sentence, then what goes through the Stage.
 */
import { describe, expect, test } from 'vitest'
import { claimIn, promiseIn } from '../../../src/stage/promises.ts'
import { Move, type MoveClass } from '../../../src/stage/index.ts'
import { readGenerated } from '../../support/python-text.ts'
import { makeStage, resultEvent, say } from '../../support/stage.ts'

const OBJECTS = [
  'calendar', 'availability', 'dates', 'days', 'nights', 'rooms', 'rates', 'prices', 'calendario', 'disponibilidad',
  'fechas', 'noches', 'habitaciones', 'tarifas', 'precios',
]

describe('a claim', () => {
  test.each([
    ['opening the * calendar', "I'm opening the calendar for you.", true],
    ['opening the * calendar', "I'm opening the Atacama calendar for three nights.", true],
    ['opening the * calendar', "I'm opening the one two three calendar.", true],
    ['opening the * calendar', "I'm opening the one two three four calendar.", false],
    ['reviso la disponibilidad', 'Ahora REVISO la disponibilidad para noviembre.', true],
    ['abro el calendario', 'Ábro el calendario de Atacama.', true],
    ['checking availability', 'We were rechecking availability last week, and reopening it later.', false],
    ['checking availability', 'Checking availability for you.', true],
    ['opening it', '', false],
  ])('%j in %j: %j', (claim, sentence, expected) => expect(claimIn(claim, sentence)).toBe(expected))
})

describe('a promise', () => {
  test.each([
    ["I'll open the calendar.", 'open the calendar'],
    ["I'm selecting three nights to see the rates.", 'selecting three nights'],
    ["I'm opening the rooms and rates for your three nights.", 'opening the rooms'],
    ['Te abro el calendario de Atacama.', 'abro el calendario'],
    ['Voy a revisar las fechas para noviembre.', 'revisar las fechas'],
    ['Estoy buscando la disponibilidad de Atacama.', 'buscando la disponibilidad'],
    ['Déjame mostrarte las tarifas.', 'mostrarte las tarifas'],
    ['Sí, reviso las noches que pediste.', 'reviso las noches'],
    ['Let me pull up the prices for you.', 'pull up the prices'],
    ['I will check the Atacama availability now.', 'check the atacama availability'],
    ['I\u2019m just now opening the dates.', 'opening the dates'],
  ])('%j promises %j', (said, phrase) => expect(promiseIn(OBJECTS, said)).toBe(phrase))

  test.each([
    'I opened the calendar.',
    "I've opened the calendar for you.",
    'The rooms start at nine hundred a night.',
    'Rooms and rates depend on the dates.',
    "I'm sorry, the rooms are full.",
    "I'm not opening the calendar yet.",
    'No voy a abrir el calendario todavía.',
    "If you like, I'll open the calendar.",
    'Si quieres, te abro el calendario.',
    "I'll tell you more about the lodge and its nights.",
    "I'm reading you the room.",
  ])('%j promises nothing', (said) => expect(promiseIn(OBJECTS, said)).toBeNull())

  test.each(['quieres', 'quiere', 'prefieres', 'prefiere', 'deseas', 'desea', 'te', 'le', 'me', 'lo', 'la'])(
    '"si %s" is a condition', (word) => {
      expect(promiseIn(OBJECTS, `Si ${word}, te abro el calendario.`)).toBeNull()
      expect(promiseIn(OBJECTS, `${word}, te abro el calendario.`)).toBe('abro el calendario')
    },
  )

  test('an object can be said in the plural', () => {
    expect(promiseIn(['room', 'habitacion'], "I'm selecting the Suite rooms for you.")).toBe('selecting the suite rooms')
    expect(promiseIn(['…'], "I'll open the calendar.")).toBeNull()
  })
})

test('claims and promises are heard as in Python', () => {
  const data = readGenerated<{
    readonly claims: readonly (readonly [claim: string, sentence: string, expected: boolean])[]
    readonly promises: readonly (readonly [objects: readonly string[], sentence: string, expected: string | null])[]
  }>('text_rules.json')
  expect(data.promises.filter(([, , expected]) => expected !== null).length).toBeGreaterThan(300)
  for (const [claim, sentence, expected] of data.claims) expect(claimIn(claim, sentence), JSON.stringify([claim, sentence])).toBe(expected)
  for (const [objects, sentence, expected] of data.promises) expect(promiseIn(objects, sentence), JSON.stringify([objects, sentence])).toBe(expected)
})

test('long hostile text takes no time', () => {
  expect(claimIn(Array(40).fill('a').join('*') + ' b', 'a '.repeat(2_000))).toBe(false)
  expect(promiseIn(['room'], "si i'm opening ".repeat(100_000))).toBeNull()
  expect(promiseIn(['room'], `voy a ${'ar'.repeat(300_000)}${'lase'.repeat(100_000)}x`)).toBeNull()
})

const move = (id: string, verb: string | null, moveClass: MoveClass, more: { args?: string[]; claims?: string[]; objects?: string[] }) =>
  new Move({ id, verb, class: moveClass, ...more })
const CHECK = move('site.check', null, 'reversible', {
  args: ['lodge'], claims: ['opening the * calendar', 'checking availability', 'abro el calendario', 'reviso la disponibilidad'],
})
const SHOW = move('core.show', 'show', 'look', { args: ['target'] })
const PAGE = move('core.page', 'page', 'navigate', { args: ['path'], claims: ['opening it'] })
const BOOK = move('site.book', null, 'reversible', { objects: OBJECTS })
const ROOM = move('site.room', null, 'reversible', { objects: ['room', 'habitacion'] })

function guard(moves = [CHECK, SHOW, PAGE]) {
  const told: [string, string, string][] = []
  const made = makeStage({ moves, onUnkept: (each, phrase, sentence) => void told.push([each.id, phrase, sentence]) })
  /** What the turn that says this leaves unkept. */
  const heard = async (...chunks: string[]): Promise<string[][]> => {
    await say(made.stage, chunks)
    return made.stage.endTurn().map((each) => [each.move.id, each.phrase])
  }
  return { ...made, told, heard }
}

describe('a claim in a turn', () => {
  test('is kept by its move', async () => {
    const { stage, told } = guard()
    await say(stage, ["Let's look. I'm opening the ", 'calendar for you.'])
    // The tool is called at the end of the reply, after the words.
    stage.send('site.check', { lodge: 'north' })
    expect([stage.endTurn(), told]).toEqual([[], []])
  })

  test('without its move is told once', async () => {
    const { stage, told } = guard()
    const sentence = "I'm opening the northern calendar for three nights."
    await say(stage, [`November is lovely. ${sentence} `, "I'm opening the calendar now."])
    expect(stage.endTurn()).toEqual([{ move: CHECK, phrase: 'opening the * calendar', sentence }])
    expect(told).toEqual([['site.check', 'opening the * calendar', sentence]])
    // The next turn starts clean.
    expect(stage.endTurn()).toEqual([])
    expect(told).toHaveLength(1)
  })

  test('matches without its accents', async () => {
    const { heard } = guard()
    expect(await heard('Perfecto. Ahora REVISO la disponibilidad para noviembre.')).toEqual([['site.check', 'reviso la disponibilidad']])
    expect(await heard('Ya. Ábro el calendario de enero.')).toEqual([['site.check', 'abro el calendario']])
  })

  test('is kept by a move that runs, waits, was answered in the turn, or came as a cue', async () => {
    const { stage, heard } = guard()
    const ref = stage.send('site.check', { lodge: 'north' }, { queue: false })
    stage.endTurn()
    expect(await heard("I'm checking availability, the site is slow.")).toEqual([])
    await say(stage, ["I'm checking availability."])
    stage.handle(resultEvent(ref, 'site.check'))
    expect(stage.endTurn()).toEqual([])
    // Answered in an earlier turn: a new claim is a new promise.
    expect(await heard("I'm checking availability again.")).toEqual([['site.check', 'checking availability']])
    expect(await heard('{page: /rooms} Opening it now.')).toEqual([])
    stage.send('core.page', { path: '/' })
    stage.send('site.check', {})
    stage.endTurn()
    expect(stage.queued).toBe('site.check')
    expect(await heard("I'm checking availability.")).toEqual([])
  })

  test('given up in the turn does not keep it', async () => {
    const { stage, heard } = guard()
    const ref = stage.send('site.check', {}, { queue: false })
    stage.endTurn()
    stage.abandon(ref)
    expect(await heard("I'm checking availability.")).toHaveLength(1)
  })

  test('an offer, and a claim inside a longer word, are none', async () => {
    const { heard } = guard()
    expect(await heard('Shall I go on checking availability? ¿Abro el calendario?')).toEqual([])
    expect(await heard('Checking availability\uff1f')).toEqual([])
    expect(await heard('We were rechecking availability last week, and reopening it later.')).toEqual([])
  })

  test('beginTurn forgets a turn that was cut', async () => {
    const { stage } = guard()
    await say(stage, ["I'm opening the calendar."])
    stage.beginTurn()
    expect(stage.endTurn()).toEqual([])
  })

  test('in two pieces of speech is not one sentence', async () => {
    const { stage } = guard()
    await say(stage, ["I'm checking"], ['availability. Yes.'])
    expect(stage.endTurn()).toEqual([])
  })
})

describe('the shape of a promise in a turn', () => {
  test.each([
    ["I'll open the calendar. I'm checking the northern lodge for November.", 'open the calendar'],
    ["I'm selecting three nights to see the rates.", 'selecting three nights'],
    ["Happy to help. I'm opening the rooms and rates for your three nights.", 'opening the rooms'],
  ])('%j: told once, as the first move that it names', async (said, phrase) => {
    expect(await guard([BOOK, ROOM, SHOW]).heard(said)).toEqual([['site.book', phrase]])
  })

  test('a sentence that names two moves is kept by either', async () => {
    const { stage, heard } = guard([BOOK, ROOM, SHOW])
    await say(stage, ["I'm opening the rooms and rates for your three nights."])
    stage.send('site.room', {})
    expect(stage.endTurn()).toEqual([])
    stage.handle(resultEvent('c1', 'site.room'))
    stage.endTurn()
    expect(await heard("I'm selecting the Suite room for you.")).toEqual([['site.room', 'selecting the suite room']])
  })

  test('a move with only claims does not hear it', async () => {
    const { heard } = guard()
    expect(await heard("I'll open the calendar.")).toEqual([])
    expect(await heard('Checking availability for you.')).toEqual([['site.check', 'checking availability']])
  })

  test('a promise is kept by a cue in its own sentence', async () => {
    const { heard } = guard([BOOK, ROOM, SHOW])
    expect(await heard("{show: Rooms} I'll show you the rooms at the lodge.")).toEqual([])
    // A cue in another sentence keeps nothing here, nor one of the turn before.
    expect(await heard("{show: Lodge} Here it is. I'll show you the rooms at the lodge.")).toMatchObject([['site.book', expect.anything()]])
    expect(await heard("I'll show you the rooms at the lodge.")).toHaveLength(1)
  })

  test('the first three words after a cue say where it stands', async () => {
    const { heard } = guard([BOOK, ROOM, SHOW])
    expect(await heard("{show: Rooms} I'll open rooms. They are nice.")).toEqual([])
  })

  test('a written claim is not kept by any cue', async () => {
    expect(await guard().heard("{show: Rooms} I'm checking availability.")).toHaveLength(1)
  })
})
