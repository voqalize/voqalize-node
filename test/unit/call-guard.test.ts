/**
 * The guard against a function call that the model wrote as text. The first part is the guard's own rules in
 * Python's `unit/test_gemini_leaked_call.py`; the tests there that need a whole brain are ported with the brains.
 * The second part compares it with Python on some thousand texts, `parity/generated/callguard.json`.
 */
import { describe, expect, test } from 'vitest'
import { findSpokenCall, looksLikeCall, SpeechGuard, tailStart } from '../../src/voice/call-guard.ts'
import { readGenerated, utf16Index } from '../support/python-text.ts'

const LEAKED = 'certain_tool_call\n  "name": "default_api:read_screen",\n  "arguments": {}\n}'
const LONGEST_HEAD = 'certain_tool_call'.length
const SPEECH = 'Sure, the Dubai trip is open; the default plan is fine, tools are ready, '
  + 'and a call-back is booked for Tuesday at 4. '
  + 'दुबई वाली ट्रिप खोल रही हूँ, {एक पल}। '
  + 'Certainly — the <b>best</b> option is `Goa`, or [1, 2] of them.'

describe('as in Python', () => {
  test.each([1, 2, 3, 5, 8, 13])('speech in pieces of %i holds at most a head, and loses nothing', (size) => {
    const guard = new SpeechGuard()
    const chars = [...SPEECH]
    let taken = 0
    for (let i = 0; i < chars.length; i += size) {
      const piece = chars.slice(i, i + size).join('')
      taken += piece.length
      guard.release(piece)
      if (guard.leaked === false) expect(taken - guard.said.join('').length).toBeLessThanOrEqual(LONGEST_HEAD)
    }
    guard.settle({ malformed: false })
    expect(guard.leaked).toBe(false)
    expect(guard.said.join('')).toBe(SPEECH)
  })

  test('speech in whole words holds nothing', () => {
    const guard = new SpeechGuard()
    for (const word of SPEECH.split(' ')) expect(guard.release(`${word} `)).toEqual([`${word} `])
  })

  test.each<[string, boolean | null]>([
    [LEAKED, true],
    ["default_api.open_itinerary(id='x')", true],
    ['print(default_api.read_screen())', true],
    ['{"name": "read_screen", "args": {}}', true],
    ['{\n  "name"', true],
    ['[{"function": "x"}]', true],
    ['<tool_call>', true],
    ['```json\n{', true],
    ['read_screen()', true],
    ['Sure, opening it.', false],
    ['Certainly.', false],
    ['Tools are ready.', false],
    ['दुबई वाली ट्रिप खुल गई।', false],
    ['{Dubai} is open', false],
    ['"Dubai" is open', false],
    ['<b>bold', false],
    ['[1, 2]', false],
    ['Default', null],
    ['certain', null],
    ['{', null],
    ['{"na', null],
    ['', null],
  ])('the opening %j decides: %j', (text, verdict) => expect(looksLikeCall(text)).toBe(verdict))
})

interface Data {
  readonly openings: readonly (readonly [text: string, verdict: boolean | null])[]
  readonly positions: readonly (readonly [text: string, start: number, call: number | null, tail: number])[]
  readonly units: readonly {
    readonly pieces: readonly string[]
    readonly malformed: boolean
    readonly out: readonly (readonly [released: readonly string[], leaked: boolean | null])[]
    readonly said: readonly string[]
  }[]
}
const data = readGenerated<Data>('callguard.json')

describe('against Python', () => {
  test('the same openings are calls', () => {
    expect(data.openings.length).toBeGreaterThan(2500)
    for (const [text, verdict] of data.openings) expect(looksLikeCall(text), JSON.stringify(text)).toBe(verdict)
  })

  test('a call and the start of one are found at the same places', () => {
    expect(data.positions.filter(([, , call]) => call !== null).length).toBeGreaterThan(300)
    for (const [text, start, call, tail] of data.positions) {
      const from = utf16Index(text, start)
      const got = { call: findSpokenCall(text, from), tail: tailStart(text, from) }
      expect(got, JSON.stringify([text, start])).toEqual({ call: call === null ? -1 : utf16Index(text, call), tail: utf16Index(text, tail) })
    }
  })

  test('the same pieces come out at the same moments', () => {
    for (const { pieces, malformed, out, said } of data.units) {
      const guard = new SpeechGuard()
      const got = pieces.map((piece) => [guard.release(piece), guard.leaked])
      got.push([guard.settle({ malformed }), guard.leaked])
      expect({ out: got, said: guard.said }, JSON.stringify(pieces)).toEqual({ out, said })
    }
  })
})

test('a character cut into halves between two pieces is still what stands before a word', () => {
  // A mathematical capital A is a letter, so no word begins behind it.
  const guard = new SpeechGuard()
  const pieces = ['Hi \ud835', '\udc00certain_tool_call']
  expect(pieces.map((piece) => guard.release(piece))).toEqual(pieces.map((piece) => [piece]))
  expect(guard.leaked).toBe(false)
})

test('more text after the answer was settled goes on from the end that was held', () => {
  const guard = new SpeechGuard()
  expect(guard.release('Use the xd default')).toEqual(['Use the xd '])
  expect(guard.settle({ malformed: false })).toEqual(['default'])
  expect(guard.release('default_api:x')).toEqual(['default_api:x'])
})

test.each([
  ['spaces', '{', ' '], ['new lines, before anything', '', '\n'], ['braces', '{', '{'], ['one long word', '{', 'a'], ['one quote after another', '"', '"'],
])('a model that writes %s without end is read once, not again with every piece', (_name, first, piece) => {
  const guard = new SpeechGuard()
  guard.release(first)
  // Read again each time, this would be some 10^10 characters: minutes.
  for (let i = 0; i < 200_000; i++) guard.release(piece)
  expect(guard.leaked).toBe(null)
  expect(guard.release(piece === 'a' ? '_' : '"name":')).toEqual([])
  expect(guard.leaked).toBe(true)
})

test('a word too long for a key is speech, however it ends', () => {
  const guard = new SpeechGuard()
  const pieces = ['{', 'x'.repeat(300), 'name', ':']
  expect(pieces.map((piece) => guard.release(piece))).toEqual([[], [], [], pieces])
})

test.each(['{', '{ ', '`` ', '<tool', '{"', 'default_ap', 'certain_tool_cal', ' ', 'c', '{"na'])('a long text of %j takes no time', (part) => {
  const text = `Of course. ${part.repeat(200_000)}`
  expect(findSpokenCall(text)).toBe(-1)
  const guard = new SpeechGuard()
  guard.release(text)
  guard.settle({ malformed: false })
  expect(guard.said.join('')).toBe(text)
})

// Python's list, in its order. Only a text that has nothing else of a call needs its own word here.
test.each([
  '```', 'tool_call', 'tool_code', 'tool_use', 'certain_tool_call', 'function_call', 'functions.', 'default_api', 'print(default_api',
])('a reply that begins with %s is a call', (head) => {
  expect(looksLikeCall(head)).toBe(true)
  expect(looksLikeCall(`${head} x`)).toBe(true)
  // Not yet, while it is still coming.
  expect(looksLikeCall(head.slice(0, -1))).toBeNull()
})
