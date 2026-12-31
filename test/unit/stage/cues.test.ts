/**
 * The cue parser. The first part is Python's `unit/stage/test_cues.py`, every test of it. The second compares it
 * with Python on some thousand runs, `parity/generated/cues.json`. The third is what Python's text cannot show.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { setLogSink } from '../../../src/internal/logger.ts'
import { oneLine } from '../../../src/internal/log-text.ts'
import { CueParser, sentences, type AutoCue, type AutoCues, type CueParserOptions, type RawCue } from '../../../src/stage/cues.ts'
import { MAX_CUE, RELEASE_CHARS } from '../../../src/stage/index.ts'
import { readGenerated } from '../../support/python-text.ts'
import { captureLogs, settled } from '../../support/session.ts'

const VERBS = ['page', 'show', 'faq', 'pick']

function runWith(options: CueParserOptions, ...chunks: string[]): [spoken: string, cues: RawCue[]] {
  const parser = new CueParser(VERBS, options)
  const steps = [...chunks.map((chunk) => parser.feed(chunk)), parser.flush()]
  return [steps.map(([text]) => text).join(''), steps.flatMap(([, cues]) => cues)]
}
const run = (...chunks: string[]): [spoken: string, cues: RawCue[]] => runWith({}, ...chunks)
const placeOf = ({ verb, args, at, before }: RawCue): unknown[] => [verb, args, at, before]

/** An `auto` that adds nothing, and the sentences it was asked about. */
function listener(): { seen: string[]; auto: AutoCues } {
  const seen: string[] = []
  return { seen, auto: (sentence) => (seen.push(sentence), []) }
}

describe('as in Python', () => {
  test('cues leave the speech and anchor to the words after them', () => {
    const [spoken, cues] = run(
      '{page: /}{show: How Potion works} It takes three steps. {show: Train video AI} First, you train the AI on you.',
    )
    expect(spoken).toBe(' It takes three steps. First, you train the AI on you.')
    expect(cues.map(placeOf)).toEqual([
      ['page', ['/'], 'It takes three steps. First, you train the AI on', 0],
      ['show', ['How Potion works'], 'It takes three steps. First, you train the AI on', 0],
      ['show', ['Train video AI'], 'First, you train the AI on', 23],
    ])
    expect(spoken.slice(23).startsWith('First')).toBe(true)
  })

  test('several args split on pipes and trimmed', () => {
    const [spoken, cues] = run("{pick: Size |  Large|Blue } Done, it's large and blue.")
    expect(spoken).toBe(" Done, it's large and blue.")
    expect(cues.map((cue) => cue.args)).toEqual([['Size', 'Large', 'Blue']])
  })

  test('a cue without args', () => {
    const [spoken, cues] = run('Here. {faq} We go.')
    expect(spoken).toBe('Here. We go.')
    expect(cues.map((cue) => [cue.verb, cue.args, cue.at])).toEqual([['faq', [], 'We go.']])
  })

  test('too many, empty or long args are not cues and not spoken', () => {
    expect(run(`A {pick: a|b|c|d|e} B {pick: a||b} C {show: ${'x'.repeat(81)}} D.`)).toEqual(['A B C D.', []])
  })

  test('unknown verbs and other braces are dropped, never spoken', () => {
    expect(run('Hello {mood: happy} there {"name": "x"} friend.')).toEqual(['Hello there friend.', []])
  })

  test('a stray brace past MAX_CUE is spoken', () => {
    const [spoken, cues] = run(`Open { ${'word '.repeat(Math.floor(MAX_CUE / 4))}`, 'and on.')
    expect(spoken).not.toContain('{')
    expect(spoken).toMatch(/^Open .*and on\.$/)
    expect(cues).toEqual([])
  })

  test('an unclosed brace at the end of the unit is spoken', () => {
    expect(run('Ends with {sho')).toEqual(['Ends with sho', []])
  })

  test('text without cues is identical', () => {
    const chunks = ['Hola, ', '¿cómo estás?  Bien.\n', 'Sí. $39.99 total…']
    expect(run(...chunks)).toEqual([chunks.join(''), []])
  })

  test('several cues before one sentence share its anchor, in order', () => {
    const [, cues] = run('{show: A}{faq: B} {show: C} One two three four.')
    expect(cues.map((cue) => [cue.args[0], cue.at, cue.before])).toEqual([
      ['A', 'One two three', 0], ['B', 'One two three', 0], ['C', 'One two three', 1],
    ])
  })

  test('the verb is matched in any case', () => {
    expect(run('{Show: Rooms} Here they are now.')[1].map((cue) => cue.verb)).toEqual(['show'])
  })

  test('a cue at the end fires when the voice stops', () => {
    const [spoken, cues] = run('Here is the FAQ. {faq: Can I cancel anytime?}')
    expect(spoken).toBe('Here is the FAQ. ')
    expect(cues.map((cue) => [cue.verb, cue.at, cue.before])).toEqual([['faq', '', 17]])
  })

  test('at is cut to 48 characters on a space', () => {
    const [, cues] = run('{show: Rooms} Every one of our rooms looks out across the bay to the mountains.')
    expect(cues[0]!.at).toBe('Every one of our rooms looks out across the bay')
    expect(cues[0]!.at.length).toBeLessThanOrEqual(48)
  })

  test('at collapses whitespace', () => {
    expect(run('{show: Rooms}  Every\n room   here.')[1][0]!.at).toBe('Every room here.')
  })

  test('Spanish keeps its accents', () => {
    const [spoken, cues] = run('{show: Exámenes de Resonancia} Así se agenda tu exámen.')
    expect(spoken).toBe(' Así se agenda tu exámen.')
    expect(cues.map((cue) => [cue.args, cue.at])).toEqual([[['Exámenes de Resonancia'], 'Así se agenda tu']])
  })

  test('Hindi, with danda sentence ends', () => {
    const { seen, auto } = listener()
    const [spoken, cues] = runWith({ auto }, '{show: कमरे} यह हमारा सबसे अच्छा कमरा है। {show: कीमत} कीमत यहाँ है।')
    expect(spoken).toBe(' यह हमारा सबसे अच्छा कमरा है। कीमत यहाँ है।')
    expect(seen).toEqual(['यह हमारा सबसे अच्छा कमरा है।', 'कीमत यहाँ है।'])
    expect(cues.map((cue) => [cue.args[0], cue.at, cue.before])).toEqual([
      ['कमरे', 'यह हमारा सबसे अच्छा कमरा है। कीमत यहाँ', 0],
      ['कीमत', 'कीमत यहाँ है।', spoken.indexOf('कीमत')],
    ])
  })

  test('Japanese without spaces', () => {
    const { seen, auto } = listener()
    const parser = new CueParser(VERBS, { auto })
    const [text, cues] = parser.feed('{show: 客室}ここが一番人気のお部屋です。')
    // Twelve characters of a script without spaces release it.
    expect(text).toBe('ここが一番人気のお部屋です。')
    expect(cues.map((cue) => [cue.args, cue.at, cue.before])).toEqual([[['客室'], 'ここが一番人気のお部屋です。', 0]])
    // Only six characters follow it so far.
    expect(parser.feed('{show: 料金}料金はこちら。')[1]).toEqual([])
    expect(parser.flush()[1].map((cue) => [cue.at, cue.before])).toEqual([['料金はこちら。', 14]])
    // A full-width stop ends a sentence with no space after it.
    expect(seen).toEqual(['ここが一番人気のお部屋です。', '料金はこちら。'])
  })

  test('a cue split across chunks still parses', () => {
    const [spoken, cues] = run('Plans start low. {sh', 'ow: Pricing pl', 'ans} Thirty-nine dol', 'lars a month.')
    expect(spoken).toBe('Plans start low. Thirty-nine dollars a month.')
    // Released once three whole words follow it; the fourth may still grow.
    expect(cues.map((cue) => [cue.args, cue.at, cue.before])).toEqual([[['Pricing plans'], 'Thirty-nine dollars a', 17]])
  })

  test('a cue waits for three whole words', () => {
    const parser = new CueParser(VERBS)
    expect(parser.feed('{show: Rooms} One two thr')).toEqual([' One two thr', []])
    expect(parser.feed('ee')).toEqual(['ee', []])
    const [text, cues] = parser.feed(' four')
    expect(text).toBe(' four')
    expect(cues.map((cue) => cue.at)).toEqual(['One two three'])
  })

  test('the space after a removed cue is not said twice across chunks', () => {
    expect(run('Look here. ', '{show: Rooms}', ' The rooms.')[0]).toBe('Look here. The rooms.')
  })

  test('the unit is carried', () => {
    const parser = new CueParser(VERBS, { unit: 2 })
    parser.feed('{show: Rooms} Here.')
    expect(parser.flush()[1].map((cue) => cue.unit)).toEqual([2])
  })

  test('each sentence is offered for the moves it did not bring', () => {
    const seen: unknown[] = []
    const auto: AutoCues = (...given) => {
      seen.push(given)
      return given[0].includes('dormant') ? [['show', ['Re-engage dormant leads']]] : []
    }
    const [spoken, cues] = runWith({ auto }, '{page: /sales} Hi. Reps wake up dor', 'mant leads, too. Want pricing?')
    expect(seen).toEqual([
      ['Hi.', 0, [['page', ['/sales']]]], ['Reps wake up dormant leads, too.', 1, []], ['Want pricing?', 2, []],
    ])
    expect(cues.map((cue) => [...placeOf(cue), cue.auto])).toEqual([
      ['page', ['/sales'], 'Hi. Reps wake up', 0, false],
      ['show', ['Re-engage dormant leads'], 'Reps wake up dormant leads, too. Want', 5, true],
    ])
    expect(spoken.slice(5).startsWith('Reps')).toBe(true)
  })

  test('backstop cues with unknown verbs are dropped', () => {
    setLogSink(() => {})
    const [, cues] = runWith({ auto: () => [['wave', []], ['show', ['Rooms']]] }, 'Our rooms are lovely.')
    expect(cues.map((cue) => [cue.verb, cue.args, cue.at])).toEqual([['show', ['Rooms'], 'Our rooms are lovely.']])
  })

  test('a backstop cue keeps the order of the model cues', () => {
    // The model's cue sits in the middle and was found first; the other belongs at the start, so it fires first.
    const [, cues] = runWith({ auto: (text) => [['show', [text.slice(0, 3)]]] }, 'Our rooms {faq: Q} are lovely to see now.')
    expect(cues.map((cue) => [cue.verb, cue.auto, cue.before])).toEqual([['show', true, 0], ['faq', false, 10]])
  })
})

type Cue = readonly [string, readonly string[], string, number, number, boolean, readonly string[] | null, string]
/** What a callback did, besides what it returned: `feed` is a text for this parser, or null for a flush. */
interface Answer {
  readonly feed?: string | null
  readonly raise?: true
  readonly cues?: readonly AutoCue[] | null
  readonly cue?: { readonly args: readonly string[]; readonly resolved: readonly string[] | null } | null
}
interface Data {
  readonly verbs: readonly string[]
  readonly sentences: readonly (readonly [text: string, sentences: readonly string[]])[]
  readonly runs: readonly {
    readonly unit: number
    readonly auto: boolean
    readonly check: boolean
    readonly chunks: readonly string[]
    readonly steps: readonly (readonly [text: string | null, cues: readonly Cue[], events: readonly (readonly unknown[])[]])[]
  }[]
}
const data = readGenerated<Data>('cues.json')

const listed = (cue: RawCue): Cue =>
  [cue.verb, cue.args, cue.at, cue.before, cue.unit, cue.auto, cue.resolved, cue.sentence]

/**
 * Python's line as Node writes it: what was said and what a cue holds are at DEBUG, and the one character
 * here that is newer than Python 3.12's Unicode is printed as it is. Both are approved.
 */
function asInNode(event: readonly unknown[]): readonly unknown[] {
  if (event[0] !== 'log') return event
  const [, level, message] = event as [string, string, string]
  return ['log', message.startsWith('stage: backstop cue ') ? level : 'DEBUG', oneLine(message).replaceAll('\\u0897', '\u0897')]
}

/** Runs the parser on the chunks, with callbacks that answer what they answered in Python. */
function replay({ unit, auto, check, steps }: Data['runs'][number], chunks: readonly string[]): unknown[] {
  const answers = steps.flatMap(([, , events]) => events.filter(([name]) => ['auto', 'check', 'unknown'].includes(name as string)))
  let events: unknown[] = []
  setLogSink(({ level, message }) => void events.push(['log', level, message]))
  const called = (name: string, ...given: unknown[]): Answer => {
    const answer = (answers.shift()?.at(-1) ?? {}) as Answer
    events.push([name, ...given, answer])
    if (answer.feed !== undefined) events.push(['again', ...step(answer.feed)])
    if (answer.raise) throw new Error('boom')
    return answer
  }
  const parser = new CueParser(data.verbs, {
    unit,
    auto: auto ? (...given) => called('auto', ...given).cues as readonly AutoCue[] : null,
    onUnknown: (cue) => void called('unknown', listed(cue)),
    check: check ? (cue) => {
      const got = called('check', listed(cue)).cue
      return got ? { ...cue, ...got } : null
    } : null,
  })
  function step(chunk: string | null): unknown[] {
    try {
      const [text, cues] = chunk === null ? parser.flush() : parser.feed(chunk)
      return [text, cues.map(listed)]
    } catch {
      return [null, []]
    }
  }
  return [...chunks, null].map((chunk) => {
    const done = [...step(chunk), events]
    events = []
    return done
  })
}

/** Moves each cut that comes before an emoji into the middle of it. */
function cutInHalves(chunks: readonly string[]): string[] {
  const out = [...chunks]
  for (let i = 1; i < out.length; i++) {
    if (!/^[\ud800-\udbff][\udc00-\udfff]/.test(out[i]!)) continue
    out[i - 1] += out[i]![0]!
    out[i] = out[i]!.slice(1)
  }
  return out
}

afterEach(() => setLogSink(null))

describe('against Python', () => {
  const runs = data.runs.map((each) => ({ ...each, steps: each.steps.map(([text, cues, events]) => [text, cues, events.map(asInNode)] as const) }))

  test('the data holds what it is for', () => {
    expect(runs.length).toBeGreaterThanOrEqual(5895)
    const events = runs.flatMap(({ steps }) => steps.flatMap(([, , each]) => each))
    const count = (name: string): number => events.filter(([each]) => each === name).length
    for (const name of ['auto', 'check', 'unknown', 'again']) expect(count(name), name).toBeGreaterThan(300)
    expect(runs.flatMap(({ steps }) => steps).filter(([text]) => text === null).length).toBeGreaterThan(300)
  })

  test('the same speech, cues, calls and log lines come out at the same moments', () => {
    for (const each of runs) expect(replay(each, each.chunks), JSON.stringify(each.chunks)).toEqual(each.steps)
  })

  test('a cut in the middle of an emoji changes nothing', () => {
    let count = 0
    for (const each of runs) {
      const halves = cutInHalves(each.chunks)
      // A callback that feeds the parser would put its text between the halves.
      if (halves.every((chunk, i) => chunk === each.chunks[i]) || each.steps.some(([, , events]) => events.some(([name]) => name === 'again'))) continue
      count++
      expect(replay(each, halves), JSON.stringify(halves)).toEqual(each.steps)
    }
    expect(count).toBeGreaterThan(200)
  })

  test('the same sentences', () => {
    for (const [text, expected] of data.sentences) expect(sentences(text), JSON.stringify(text)).toEqual(expected)
  })
})

describe('half an emoji', () => {
  test('is held until the other half comes, inside a cue too', () => {
    const parser = new CueParser(VERBS)
    expect(parser.feed('Hi \ud83d')[0]).toBe('Hi ')
    expect(parser.feed('\ude42 {show: \ud83d')[0]).toBe('\u{1f642} ')
    expect(parser.feed('\ude42} there')[0]).toBe('there')
    expect(parser.flush()[1].map(placeOf)).toEqual([['show', ['\u{1f642}'], 'there', 5]])
  })

  test('that never gets the other one is what the wire makes of it', () => {
    expect(run('Hi \ud83d', ' you')[0]).toBe('Hi \ufffd you')
    expect(run('Hi \ud83d')[0]).toBe('Hi \ufffd')
    expect(run('Hi {sho\ud83d')[0]).toBe('Hi sho\ufffd')
  })
})

describe('the callbacks', () => {
  const failure = new Error('mine')
  const fail = (): never => {
    throw failure
  }

  test('what one throws comes out of feed, and the parser goes on', () => {
    const auto = new CueParser(VERBS, { auto: fail })
    expect(() => auto.feed('One. ')).toThrow(failure)
    expect(auto.feed('Two')[0]).toBe('Two')
    // The text of this chunk is lost, as in Python: it was never returned.
    const unknown = new CueParser(VERBS, { onUnknown: fail })
    expect(() => unknown.feed('One {wave} two')).toThrow(failure)
    expect(unknown.feed('Three')).toEqual(['Three', []])
    const check = new CueParser(VERBS, { auto: () => [], check: fail })
    expect(() => check.feed('{show: A} One two three four. ')).toThrow(failure)
    expect(check.feed('Next')[1].map((cue) => [cue.args, cue.resolved])).toEqual([[['A'], null]])
  })

  test.each([
    ['One two three. ', ['show 5', 'faq 0', 'One two three.: faq show']],
    // This sentence ends where the cue of the lost text stands, so that cue is in the next one.
    ['Yes!! Then more. ', ['faq 0', 'Yes!!: faq', 'show 5', 'Then more.: show']],
  ])('a cue of a text that was lost stays where that text was: %s', (text, expected) => {
    const calls: string[] = []
    const parser = new CueParser(VERBS, {
      onUnknown: fail,
      auto: (sentence, _index, placed) => (calls.push(`${sentence}: ${placed.map(([verb]) => verb).join(' ')}`), []),
      check: (cue) => (calls.push(`${cue.verb} ${cue.before}`), cue),
    })
    expect(() => parser.feed('1234 {show: A} {wave}')).toThrow(failure)
    const cues = [...parser.feed(`{faq}${text}`)[1], ...parser.flush()[1]]
    // As Python does: checked in the order they were found, then by place.
    expect(calls).toEqual(expected)
    expect(cues.map((cue) => [cue.verb, cue.before])).toEqual([['faq', 0], ['show', 5]])
  })

  test.each<[string, object]>([['auto', { auto: async () => [] }], ['check', { auto: () => [], check: async (cue: RawCue) => cue }]])(
    '%s that gives a promise fails, and says why',
    (name, options) => {
      expect(() => run2(options)).toThrow(new RegExp(`CueParser: ${name} must return .*, not a promise`))
    },
  )
  const run2 = (options: object): unknown => runWith(options, '{show: A} One two. ')

  test('a promise that fails is logged, and does not end the process', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    const { lines, stop } = captureLogs()
    const later = async (): Promise<never> => fail()
    expect(() => run2({ auto: later })).toThrow(TypeError)
    expect(() => run2({ auto: () => [], check: later })).toThrow(TypeError)
    expect(runWith({ onUnknown: later as () => void }, 'One {wave} two.')[0]).toBe('One two.')
    await settled()
    stop()
    process.off('unhandledRejection', unhandled)
    expect(unhandled).not.toHaveBeenCalled()
    expect(lines.filter(({ level }) => level === 'ERROR').map(({ message, error }) => [message, error])).toEqual(
      ['auto', 'check', 'onUnknown'].map((name) => [`CueParser: ${name} gave a promise, which failed`, failure]),
    )
  })

  test('are called without the parser as this', () => {
    const seen: unknown[] = []
    const note = function (this: unknown): never[] {
      seen.push(this)
      return []
    }
    runWith({ auto: note, check: (function (this: unknown) { seen.push(this) }), onUnknown: note }, '{show: A} One {wave} two.')
    expect(seen).toEqual([undefined, undefined, undefined])
  })

  test('cannot change what the parser keeps', () => {
    const mine = ['A']
    const [, cues] = runWith({
      auto: (_text, _index, placed) => {
        expect(() => (placed as unknown[]).push('x')).toThrow(TypeError)
        return [['faq', mine]]
      },
      check: (cue) => {
        expect(() => (cue.args as string[]).push('x')).toThrow(TypeError)
        return { ...cue, resolved: mine }
      },
    }, '{show: Q} One two. ')
    mine.push('later')
    expect(cues.map((cue) => [cue.verb, cue.args, cue.resolved])).toEqual([['show', ['Q'], ['A']], ['faq', ['A'], null]])
    for (const cue of cues) expect([cue, cue.args].every(Object.isFrozen)).toBe(true)
  })

  test.each<[number, number]>([
    [NaN, 0], [Infinity, 8], [-Infinity, 0], [-0.5, 0], [6, 4], [5, 4], [4, 4], [3, 0],
  ])('an offset of %d is the word at %i', (offset, before) => {
    const [, cues] = runWith({ auto: () => [['show', ['A'], offset]] }, 'One two four')
    expect(cues.map((cue) => cue.before)).toEqual([before])
  })

  test.each<[string, unknown]>([
    ['half a character', ['show', ['A'], 1.5]], ['an offset that is text', ['show', ['A'], '1']], ['an offset of null', ['show', ['A'], null]],
    ['an argument that is a number', ['show', [1]]], ['no arguments', ['show']],
  ])('%s is refused', (_name, cue) => {
    expect(() => runWith({ auto: () => [cue as AutoCue] }, 'One two. ')).toThrow(TypeError)
  })

  test('check may return nothing to drop a cue, and leave resolved out', () => {
    const settle = (check: unknown): unknown[] => runWith({ auto: () => [], check: check as never }, '{show: A} One. ')[1].map((cue) => cue.resolved)
    expect(settle(() => undefined)).toEqual([])
    expect(settle(() => ({ args: ['B'] }))).toEqual([['B']])
    expect(settle((cue: RawCue) => ({ ...cue, resolved: [] }))).toEqual([[]])
  })
})

test('a callback that drops a cue it has already sent, by a flush, fails as in Python', () => {
  const parser: CueParser = new CueParser(VERBS, {
    auto: () => [],
    check: () => {
      expect(parser.flush()[1]).toHaveLength(1)
      return null
    },
  })
  expect(() => parser.feed('{show: A} One. ')).toThrow('already sent')
})

test('a chunk that is no text is refused, and not spoken as "undefined"', () => {
  const parser = new CueParser(VERBS)
  parser.feed('One {sh')
  for (const chunk of [undefined, null, 1]) expect(() => parser.feed(chunk as never)).toThrow(TypeError)
  expect(parser.flush()[0]).toBe('sh')
})

test('what was said is logged at DEBUG only', () => {
  const { lines, stop } = captureLogs()
  runWith({ auto: (text) => (text.startsWith('Our') ? [['show', ['secret']], ['wave', []]] : []) }, 'Our secret. {wave: secret} No secret.')
  stop()
  expect(lines.map(({ level, message }) => `${level} ${message}`)).toEqual([
    "DEBUG stage: '{wave: secret}' is not a move of this brain; dropped",
    "DEBUG stage: backstop sentence 0: added {show: secret} at 0 'Our secret.'",
    "INFO stage: backstop cue 'wave' is not a move; dropped",
    "DEBUG stage: backstop sentence 1: none (nothing fits) 'No secret.'",
  ])
})

describe('a model that writes without end takes no time', () => {
  const N = 100_000
  beforeEach(() => setLogSink(() => {}))
  const auto: AutoCues = (_text, index) => [['show', ['A'], index % 3], ['faq', []]]
  const check = (cue: RawCue): RawCue | null => (cue.before % 2 === 0 ? cue : null)
  // Each would take many seconds, most of them minutes, if all of the speech were read again for each chunk or cue.
  test.each([
    'a', '\n', '{', '}', '.', 'a ', 'a. ', '\u3002', '\u5ba2', '{faq}', '{faq}\n', 'a{faq}', '{faq}a. ', '{faq} \u3002', '{show: a', '{wave}', '{ ',
  ])('%j', { timeout: 120_000 }, (part) => {
    const text = `{faq}{show: ${part.replaceAll(/[{}\n]/g, '')}} ${part.repeat(N / part.length)}`
    const before = process.cpuUsage()
    for (const options of [{}, { auto }, { auto, check }]) {
      const whole = runWith(options, text)
      const single = runWith(options, ...text)
      expect(single[1].length).toBe(whole[1].length)
    }
    // The processor's time, so that other work on the machine does not count. At most 3 s here.
    const { user, system } = process.cpuUsage(before)
    expect((user + system) / 1e6).toBeLessThan(12)
  })

  test('cues at the end of a long sentence, one word at a time', () => {
    const parser = new CueParser(VERBS, { auto, check })
    parser.feed('{faq}'.repeat(N / 5))
    let count = 0
    for (let i = 0; i < N; i++) count += parser.feed('word ')[1].length
    expect(count).toBe(0)
    // `check` keeps all: they stand at 0.
    expect(parser.flush()[1]).toHaveLength(N / 5 + 2)
  })
})

// The first and the last of each script, and their neighbours outside it: those wait for three words.
test.each<[string, boolean]>([
  ['\u0e00', true], ['\u0eff', true], ['\u0f00', false], ['\u0fff', false], ['\u1000', true], ['\u109f', true], ['\u10a0', false],
  ['\u1780', true], ['\u17ff', true], ['\u1800', false], ['\u3040', true], ['\u30ff', true], ['\u3100', false],
  ['\u3400', true], ['\u4dbf', true], ['\u4dc0', false], ['\u4e00', true], ['\u9fff', true], ['\ua000', false],
  ['\uf900', true], ['\ufaff', true], ['\ufb00', false], ['\uff65', false], ['\uff66', true], ['\uff9f', true], ['\uffa0', false],
])('%j is of a script without spaces: %s', (char, isSpaceless) => {
  const parser = new CueParser(VERBS)
  expect(parser.feed(`{show: a}${char.repeat(RELEASE_CHARS)}`)[1]).toHaveLength(isSpaceless ? 1 : 0)
})
