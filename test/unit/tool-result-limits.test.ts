/**
 * What the model does not get of a tool's result, on both brains: the limits E2 and E3, which say so in the log, and
 * what else is left out. Python has no such limits, but for 254 levels on OpenAI, where the turn fails.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import type { GoogleGenAI } from '@google/genai'
import type { OpenAI } from 'openai'
import { errorText } from '../../src/internal/logger.ts'
import { GeminiBrain, tool, type Tool } from '../../src/gemini/index.ts'
import { OpenAIBrain } from '../../src/openai/index.ts'
import { MAX_LEVELS, MAX_TEXT, MAX_VALUES } from '../../src/voice/tool-result.ts'
import { historyOf } from '../../src/voice/internals.ts'
import { captureLogs } from '../support/session.ts'
import { ask } from '../support/voice-model.ts'

const MARK = 'words of the caller'
const TOO_MANY = '[left out: the result has more than 1,000,000 values]'
const TOO_LONG = '[left out: the result has more than 16,000,000 characters of text]'
const TOO_DEEP = '[left out: nested too deeply]'
const TOLD = '[left out: already shown elsewhere in this result]'
const UNREADABLE = '[left out: it could not be read]'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => { logs = captureLogs() })
afterEach(() => logs.stop())

async function* stream(...events: unknown[]) { yield* events }
/** The text of the result of the tool `rows` in the conversation, which is what every later request has. */
const TOLD_BY = {
  gemini: async (tools: readonly Tool[]): Promise<string> => {
    const answer = { candidates: [{ content: { parts: [{ functionCall: { name: 'rows', args: {} } }] }, finishReason: 'STOP' }] }
    const brain = new (class extends GeminiBrain { override get tools() { return tools } })({
      client: { models: { generateContentStream: async () => stream(answer) } } as unknown as GoogleGenAI, systemInstruction: '',
    })
    await ask(brain as never)
    return JSON.stringify((historyOf(brain).at(-1) as { parts: { functionResponse: { response: unknown } }[] }).parts[0]!.functionResponse.response)
  },
  openai: async (tools: readonly Tool[]): Promise<string> => {
    const item = { type: 'function_call', call_id: 'c', name: 'rows', arguments: '{}' }
    const brain = new (class extends OpenAIBrain { override get tools() { return tools } })({
      client: { responses: { create: async () => stream({ type: 'response.output_item.done', item }, { type: 'response.completed', response: {} }) } } as unknown as OpenAI,
      systemInstruction: '', model: 'a-model',
    })
    await ask(brain as never)
    return (historyOf(brain).at(-1) as { parts: { output: string }[] }).parts[0]!.output
  },
}
const above = () => logs.lines.filter(({ level }) => level !== 'DEBUG').map(({ message, error }) => `${message} ${errorText(error)}`).join('\n')
const warnings = () => logs.lines.filter(({ level }) => level === 'WARNING').map(({ message }) => message).filter((message) => message.includes('result'))
const nested = (lists: number, inner: unknown = MARK): unknown => {
  let value = inner
  for (let i = 0; i < lists; i++) value = [value]
  return value
}
const VALUES_WARNING = 'tool rows: its result has more than 1,000,000 values, so the model does not get all of it'
const TEXT_WARNING = 'tool rows: its result has more than 16,000,000 characters of text, so the model does not get all of it'
const LEVELS_WARNING = 'tool rows: its result has more than 254 levels, so the model does not get all of it'

describe.each(['gemini', 'openai'] as const)('on %s', (brain) => {
  const told = async (result: unknown): Promise<string> => {
    const text = await TOLD_BY[brain]([tool({ name: 'rows', description: '', run: () => result })])
    expect(above()).not.toContain(MARK)
    expect(text).toMatch(/^\{"result":.*\}$/s)
    return text.slice('{"result":'.length, -1)
  }

  test('E2: the millionth value may be a list or an object, without a warning', async () => {
    for (const last of [[MARK], { a: MARK }]) {
      const rows = [...Array<unknown>(MAX_VALUES - 2).fill(1), last] // and the list itself
      expect(await told(rows) === JSON.stringify(rows)).toBe(true)
    }
    expect(warnings()).toEqual([])
  }, 60_000)

  test('E2: a list or an object that comes one later is left out, the model reads so, and the log says so once', async () => {
    for (const last of [[MARK], { a: MARK }]) {
      const rows = Array<unknown>(MAX_VALUES - 1).fill(1)
      expect(await told([...rows, last, MARK]) === JSON.stringify([...rows, TOO_MANY, MARK])).toBe(true)
      expect(warnings().splice(0)).toEqual([VALUES_WARNING])
      logs.lines.length = 0
    }
  }, 60_000)

  test('E2: plain values are told whole, however many they are', async () => {
    const flat = Array<number>(1_200_000).fill(1)
    expect(await told(flat) === JSON.stringify(flat)).toBe(true)
    const fields = Object.fromEntries(flat.map((one, i) => [`f${i}`, one]))
    expect(await told(fields) === JSON.stringify(fields)).toBe(true)
    expect(warnings()).toEqual([])
  }, 60_000)

  test('E2: what a toJSON gives is one value', async () => {
    const one = { toJSON: () => 1 }
    expect(await told(Array<object>(MAX_VALUES - 1).fill(one)) === JSON.stringify(Array<number>(MAX_VALUES - 1).fill(1))).toBe(true)
    expect(warnings()).toEqual([])
  }, 60_000)

  test('E2: one text stands for neighbours in a list, and for all that an object leaves out', async () => {
    const full = Array<number>(MAX_VALUES).fill(1)
    const text = await told({ a: [[1], full, [MARK], {}, 5, [MARK]], b: 'plain', c: [MARK], d: 6, e: new Map([[MARK, 1]]) })
    expect(text.replace(/(,1)+/, ',…')).toBe(`{"a":[[1],[1,…],"${TOO_MANY}",5,"${TOO_MANY}"],"b":"plain","[left out]":"${TOO_MANY}","d":6}`)
    expect(warnings()).toEqual([VALUES_WARNING])
  }, 60_000)

  test('E2: a field of the tool with the name of ours stays, wherever it is, and ours has a free name', async () => {
    const full = Array<number>(MAX_VALUES).fill(1)
    const told2 = async (result: object) => (await told(result)).replace(/(,1)+/, ',…')
    expect(await told2({ '[left out]': MARK, a: full, b: {} })).toBe(`{"[left out]":"${MARK}","a":[1,…],"[left out 2]":"${TOO_MANY}"}`)
    expect(await told2({ a: full, b: {}, '[left out]': MARK, '[left out 2]': 5 })).toBe(`{"a":[1,…],"[left out 3]":"${TOO_MANY}","[left out]":"${MARK}","[left out 2]":5}`)
    // One that is left out itself needs no name.
    expect(await told2({ a: full, '[left out]': {}, z: 5 })).toBe(`{"a":[1,…],"[left out]":"${TOO_MANY}","z":5}`)
  }, 60_000)

  test('a list as the key of a map is its values, and has a short name when it holds more than 1,000', async () => {
    let twice: unknown[] = [1]
    for (let i = 0; i < 60; i++) twice = [twice, twice]
    const circle: unknown[] = []
    circle.push(circle)
    const key = async (list: unknown) => told(new Map([[list, 5]]))
    expect(await key([1, [2, [null, 'x']], new Uint8Array([3, 4])])).toBe('{"1,2,,x,3,4":5}')
    expect(await key(Array<number>(1000).fill(1))).toBe(`{"${Array<number>(1000).fill(1).join()}":5}`)
    for (const list of [Array<number>(1001).fill(1), twice, circle]) expect(await key(list)).toBe('{"[object Array]":5}')
  })

  test('E4: 16 million characters of text are told, and a text that is one longer is left out; a shorter one after it stays', async () => {
    const half = MAX_TEXT / 2
    const whole = ['a'.repeat(half), 'b'.repeat(half)]
    expect(await told(whole) === JSON.stringify(whole)).toBe(true)
    expect(warnings()).toEqual([])
    // No pattern: one that repeats uses up the stack on a text of this size.
    const cut = (text: string) => text.replace(whole[0]!, `<${half}>`).replace('a'.repeat(half - 1), `<${half - 1}>`)
    expect(cut(await told(['a'.repeat(half), MARK.repeat(half), 'c'.repeat(half + 1), 'a'.repeat(half - 1), 'x', 'y', 5])))
      .toBe(`["<${half}>","${TOO_LONG}","<${half - 1}>","x","${TOO_LONG}",5]`)
    expect(warnings()).toEqual([TEXT_WARNING])
  }, 60_000)

  test('E4: names of fields count, and those that are too long are left out with their values', async () => {
    const name = 'n'.repeat(MAX_TEXT - 2)
    const long = `${MARK}${'x'.repeat(10)}`
    expect((await told({ [name]: 'v', a: 1, [long]: MARK, [`${long}2`]: 2, z: 3, b: 'w' })).replace(name, '<n>'))
      .toBe(`{"<n>":"v","a":1,"[left out]":"${TOO_LONG}"}`)
    expect(warnings()).toEqual([TEXT_WARNING])
  }, 60_000)

  test('E4: every kind of text counts', async () => {
    const full = 'a'.repeat(MAX_TEXT)
    const named = Object.defineProperty(() => {}, 'name', { value: MARK })
    class Hidden { toString() { return MARK } readonly #x = 1; get x() { return this.#x } }
    for (const each of [MARK, Object(MARK), 123n, new Error(MARK), named, new Hidden(), { toJSON: () => MARK }]) {
      const text = (await told([full, each])).replace(full, '<a>')
      // Gemini writes no function, as JSON does not.
      expect(text).toBe(each === named && brain === 'gemini' ? '["<a>",null]' : `["<a>","${TOO_LONG}"]`)
    }
  }, 60_000)

  test('E4: rows that share one long text cost no more than the limit', async () => {
    const shared = `${'é'.repeat(99_999)}\ud83d`
    const text = await told(Array.from({ length: 45_000 }, () => ({ shared })))
    expect(text.length).toBeLessThan(MAX_TEXT + 45_000 * 90)
    // 159 of them: the names of the fields take some room, too.
    expect(text.split('\ufffd')).toHaveLength(160)
    expect(warnings()).toEqual([TEXT_WARNING])
  }, 60_000)

  test('E4: dates count, and the text of an error is held to it', async () => {
    const full = 'a'.repeat(MAX_TEXT - 27)
    expect((await told([full, new Date(0), new Date(0)])).replace(full, '<a>')).toMatch(/^\["<a>","1970-01-01T00:00:00(\.000)?Z","\[left out: .*"\]$/)
    const fails = tool({ name: 'rows', description: '', run: () => { throw new Error('e'.repeat(MAX_TEXT + 10)) } })
    expect(await TOLD_BY[brain]([fails])).toBe(`{"error":"${TOO_LONG}"}`)
  }, 60_000)

  test('E2: places that nobody filled are null, and after a million the rest of such an array is left out', async () => {
    const small: unknown[] = []
    small[3] = 'x'
    expect(await told(small)).toBe('[null,null,null,"x"]')
    const exact: unknown[] = []
    exact[MAX_VALUES - 2] = 'x' // and the list itself
    expect(await told(exact)).toBe(`[${'null,'.repeat(MAX_VALUES - 2)}"x"]`)
    expect(warnings()).toEqual([])
    exact.length++ // one more, and nobody filled it
    expect((await told(exact)).endsWith(`null,"x","${TOO_MANY}"]`)).toBe(true)
    logs.lines.length = 0
    const sparse: unknown[] = []
    sparse[1_700_000_000] = MARK
    const text = await told({ sparse, after: 5 })
    expect(text.replace(/(null,)+/, 'null,…')).toBe(`{"sparse":[null,…"${TOO_MANY}"],"after":5}`)
    expect(text.length).toBeLessThan(6_000_000)
    expect(warnings()).toEqual([VALUES_WARNING])
    // What was put there is a value, `undefined` too.
    expect((await told(Array<undefined>(MAX_VALUES + 5).fill(undefined))).split('null')).toHaveLength(MAX_VALUES + 6)
  }, 60_000)

  test('a promise that `toJSON` gives, a key, or one with a `then` of its own does not end the process, and a query is not run', async () => {
    const strays: unknown[] = []
    const stray = (error: unknown): void => void strays.push(error)
    process.on('unhandledRejection', stray)
    let ran = 0
    const query = { sql: 'x', then() { ran++ } }
    try {
      const fails = async (): Promise<never> => { await null; throw new Error(MARK) }
      const odd = Object.assign(fails(), { catch: null, then: null })
      const text = await told({ a: { toJSON: fails }, b: new Map([[fails(), 1]]), c: new Map([[[fails()], 1]]), odd: [odd], query })
      expect(text).toContain('"a":"[object Promise]","b":{"[object Promise]":1},"c":{"[object Promise]":1}')
      for (let i = 0; i < 5; i++) await new Promise(setImmediate)
    } finally {
      process.off('unhandledRejection', stray)
    }
    expect([strays, ran]).toEqual([[], 0])
    expect(warnings()).toHaveLength(1)
  })

  test.each<[string, (fails: Promise<never>) => unknown]>([
    ['one that a `toJSON` gives', (fails) => ({ toJSON: () => fails })],
    ['one with a `toJSON` of its own', (fails) => Object.assign(fails, { toJSON: () => 'text' })],
  ])('a promise alone in a result is caught and has its warning: %s', async (_, make) => {
    const strays: unknown[] = []
    const stray = (error: unknown): void => void strays.push(error)
    process.on('unhandledRejection', stray)
    try {
      await told({ a: make((async (): Promise<never> => { await null; throw new Error(MARK) })()) })
      for (let i = 0; i < 5; i++) await new Promise(setImmediate)
    } finally {
      process.off('unhandledRejection', stray)
    }
    expect(strays).toEqual([])
    expect(warnings()).toEqual(['tool rows: its result holds a promise, and the model does not get what comes of it. Is an await missing?'])
  })

  test('a key that is no number reads as such', async () => {
    expect(await told(new Map([[NaN, 1], [Infinity, 2]]))).toBe(brain === 'gemini' ? '{"NaN":1,"Infinity":2}' : '{"nan":1,"inf":2}')
  })

  test('bytes and small numbers as keys of a map read as in Python', async () => {
    expect(await told(new Map<unknown, unknown>([[Buffer.from('hi'), 1], [[Buffer.from('a'), 2], 2], [1e-7, 3], [1e-5, 4]])))
      .toBe('{"hi":1,"a,2":2,"1e-07":3,"1e-05":4}')
  })

  test('a key that cannot be read does not take the other fields with it', async () => {
    const { proxy, revoke } = Proxy.revocable({}, {})
    revoke()
    const date = Object.assign(new Date(NaN), { toString() { throw new Error(MARK) } })
    for (const key of [proxy, date]) expect(await told(new Map<unknown, unknown>([['a', 1], [key, 2], ['z', 3]]))).toBe(`{"a":1,"${UNREADABLE}":2,"z":3}`)
  })

  test('two notices of ours in one object have two names', async () => {
    const map = Object.assign(new Map(), { * [Symbol.iterator]() { yield ['a', Array(MAX_VALUES).fill(1)]; yield ['b', {}]; throw new Error(MARK) } })
    expect((await told(map)).replace(/(,1)+/, ',…')).toBe(`{"a":[1,…],"[left out]":"${TOO_MANY}","[left out 2]":"${UNREADABLE}"}`)
  }, 60_000)

  test('a list whose iterator throws after an item that could not be read says so once', async () => {
    const list = { * [Symbol.iterator]() { yield 1; yield { toJSON() { throw new Error(MARK) } }; throw new Error(MARK) } }
    expect(await told(list)).toBe(`[1,"${UNREADABLE}"]`)
  })

  test('a promise inside a result that fails does not end the process, and the log says that an await may be missing', async () => {
    const strays: unknown[] = []
    const stray = (error: unknown): void => void strays.push(error)
    process.on('unhandledRejection', stray)
    try {
      const fails = async (): Promise<never> => { await null; throw new Error(MARK) }
      expect(await told({ user: fails(), all: [fails()] })).toBe('{"user":"[object Promise]","all":["[object Promise]"]}')
      for (let i = 0; i < 5; i++) await new Promise(setImmediate)
    } finally {
      process.off('unhandledRejection', stray)
    }
    expect(strays).toEqual([])
    expect(warnings()).toEqual(['tool rows: its result holds a promise, and the model does not get what comes of it. Is an await missing?'])
  })

  test('a boxed value is its value, `toJSON` gets its key, and a symbol is its text', async () => {
    const named = { toJSON: (key: string) => `at ${key}` }
    expect(await told({ no: Object(false), here: named, list: [named] })).toBe('{"no":false,"here":"at here","list":["at 0"]}')
    expect(await told(Symbol('s'))).toBe('"Symbol(s)"')
  })

  test('E2: a million small lists do not become a million texts', async () => {
    const lists = Array.from({ length: MAX_VALUES }, () => [1])
    const asList = await told(lists)
    expect(asList.length).toBeLessThan(JSON.stringify(lists).length)
    expect(asList.split(TOO_MANY)).toHaveLength(2)
    const asObject = await told(Object.fromEntries(lists.map((list, i) => [`f${i}`, list])))
    expect(asObject.split(TOO_MANY)).toHaveLength(2)
  }, 60_000)

  test('E3: 254 levels with the response are all told, without a warning', async () => {
    const result = nested(MAX_LEVELS - 1)
    expect(await told(result)).toBe(JSON.stringify(result))
    expect(warnings()).toEqual([])
  })

  test('E3: of one level more the model reads that something is left out, and the log says so once', async () => {
    expect(await told({ good: MARK, deep: nested(MAX_LEVELS - 1) })).toBe(`{"good":"${MARK}","deep":${JSON.stringify(nested(MAX_LEVELS - 2, TOO_DEEP))}}`)
    expect(warnings()).toEqual([LEVELS_WARNING])
  })

  test('E3: neighbours in a list that are too deep share one text', async () => {
    const wide = [...Array<object>(1000).fill({ t: MARK }), MARK, [1], [2]]
    expect(await told(nested(MAX_LEVELS - 2, wide))).toBe(JSON.stringify(nested(MAX_LEVELS - 2, [TOO_DEEP, MARK, TOO_DEEP])))
    expect(warnings()).toEqual([LEVELS_WARNING])
  })

  test('both limits in one result are one warning', async () => {
    await told([nested(300), Array<number>(MAX_VALUES).fill(1), []])
    expect(warnings()).toEqual(['tool rows: its result has more than 1,000,000 values and more than 254 levels, so the model does not get all of it'])
  }, 60_000)

  test('a circle and what cannot be read are left out with a line at DEBUG', async () => {
    const circle: Record<string, unknown> = { good: 1, get bad(): never { throw new Error(MARK) } }
    circle['self'] = [circle, circle, 2, circle]
    circle['items'] = { * [Symbol.iterator]() { yield 1; throw new Error(MARK) } }
    expect(await told(circle)).toBe(`{"good":1,"bad":"${UNREADABLE}","self":["${TOLD}",2,"${TOLD}"],"items":[1,"${UNREADABLE}"]}`)
    expect(warnings()).toEqual([])
    const [line] = logs.lines.filter(({ message }) => message.startsWith('tool rows: '))
    expect(line).toMatchObject({ level: 'DEBUG', message: `tool rows: not all of its result is told to the model: ${UNREADABLE} ${TOLD}` })
  })

  test('a map whose iterator throws keeps the fields before, also one with the name of ours', async () => {
    const map = Object.assign(new Map(), { * [Symbol.iterator]() { yield ['[left out]', MARK]; throw new Error(MARK) } })
    expect(await told(map)).toBe(`{"[left out]":"${MARK}","[left out 2]":"${UNREADABLE}"}`)
  })

  test('what could not be read is not said to be shown elsewhere', async () => {
    const broken = { get [Symbol.iterator](): never { throw new Error(MARK) } }
    const list: unknown[] = []
    list.push(list, broken, 1, broken)
    expect(await told(list)).toBe(`["${TOLD}","${UNREADABLE}",1,"${UNREADABLE}"]`)
  })

  test('an ordinary result gives no line', async () => {
    const shared = { q: 1 }
    expect(await told([shared, shared, null, 'x'])).toBe('[{"q":1},{"q":1},null,"x"]')
    expect(logs.lines.filter(({ message }) => message.startsWith('tool '))).toEqual([])
  })
})

test('an object under two names that become one on Gemini is shown where the model can see it', async () => {
  const shared = { q: 1 }
  const result: Record<string, unknown> = { '\ud83d': shared, '\ude00': shared }
  const list: unknown[] = [result]
  list.unshift(list)
  expect(await TOLD_BY.gemini([tool({ name: 'rows', description: '', run: () => list })])).toBe(`{"result":["${TOLD}",{"\ufffd":{"q":1}}]}`)
})

test.each(['gemini', 'openai'] as const)('E4 with bytes, on %s: they are their text, and count as that; and so does raw JSON', async (brain) => {
  const full = 'a'.repeat(MAX_TEXT - 6)
  const told = async (each: unknown): Promise<string> => {
    const text = await TOLD_BY[brain]([tool({ name: 'rows', description: '', run: () => [full, each] })])
    return text.replace(full, '<a>')
  }
  const raw = (text: string): unknown => (JSON as unknown as { rawJSON(text: string): unknown }).rawJSON(text)
  // Six characters fit, whatever number of bytes they have: 6, or 18.
  for (const fits of ['123456', '☕☕☕☕☕☕']) expect(await told(Buffer.from(fits))).toBe(`{"result":["<a>","${fits}"]}`)
  for (const each of [new Uint8Array([104, 105]), new TextEncoder().encode('hi').buffer, new Map([['k', Buffer.from('hi')]])]) expect(await told(each)).toContain('"hi"')
  expect(await told(Uint8Array.of(97, 0xff))).toBe('{"result":["<a>","a\ufffd"]}')
  if (brain === 'openai') expect(await told(raw('123456'))).toBe('{"result":["<a>",123456]}')
  for (const long of [Buffer.from('1234567'), Buffer.from('☕☕☕☕☕☕☕'), 1234567n, Buffer.alloc(50_000_000), ...(brain === 'openai' ? [raw('1234567')] : [])]) {
    expect(await told(long)).toBe(`{"result":["<a>","${TOO_LONG}"]}`)
  }
}, 60_000)
