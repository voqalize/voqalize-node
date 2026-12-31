/** What the model reads of a tool, and how its arguments are read, against Python (`parity/python/tool_output.py`). */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, test } from 'vitest'
import { BENCH } from '../../parity/runners/bench.ts'
import { readArguments } from '../../src/openai/arguments.ts'
import { writeOutput } from '../../src/openai/output.ts'
import { readJson } from '../../src/wire/json.ts'

const python = JSON.parse(readFileSync(join(BENCH, 'generated/tool_output.json'), 'utf8')) as {
  outputs: Record<string, { text?: string; error?: string }>
  floats: [string, string][]
  arguments: [string | null, string | null, string | null][]
}

const nested = (levels: number): unknown => {
  let value: unknown = 1
  for (let i = 0; i < levels; i++) value = [value]
  return value
}
const circle: Record<string, unknown> = { a: 1 }
circle['self'] = [circle]
class Row {
  readonly name: string
  readonly price: number | null
  constructor(name: string, price: number | null = null) { this.name = name; this.price = price }
}
class Spelled { toString(): string { return 'as it says' } }
const AT = '2026-01-02T03:04:05'
const shared = { q: 1 }

/** The twins of `RESULTS`. */
const RESULTS: Record<string, unknown> = {
  text: 'héllo <b>&\x1f\x7f/"\\ 😀\b\f\n\r\t\u2028\u2029\0', empty_text: '',
  whole: 3, negative: -3, largest_safe: Number.MAX_SAFE_INTEGER, minus_zero: -0, bigint: 2n ** 70n,
  nan: NaN, infinity: Infinity, minus_infinity: -Infinity, none: null, true: true, false: false,
  list: [1, 2.5, undefined, 'x', NaN, [], {}],
  object: { b: null, a: [1.5, null], left: undefined, 'é\n': { z: 1, y: -Infinity } },
  objects_of_a_class: [new Row('tea', 2.5), new Row('milk')],
  map: new Map<unknown, number>([['a', 1], [null, 2], [true, 3], [7, 4], [1.5, 5], [NaN, 6], [-Infinity, 7], [new Date(`${AT}Z`), 8]]),
  map_of_numbers: new Map<unknown, number>([[1.5e-6, 1], [-2.5, 2], [Infinity, 3], [1.5e300, 4], [123456.789, 5], [2n ** 70n, 6], [1e-5, 7]]),
  set: new Set([3]), iterator: [0, 1, 2].values(),
  bytes: Buffer.from('é ☕'), bytes_with_a_mark: Buffer.from('\ufeffa'), bytes_no_text: Uint8Array.of(97, 98, 0xff),
  date: new Date(`${AT}Z`), date_with_milliseconds: new Date(`${AT}.678Z`), date_as_part: { at: [new Date(`${AT}Z`)] },
  exception: Object.assign(new Error('boom'), { code: 'E' }), spelled: new Spelled(), shared: [shared, shared], circle,
  levels_253: nested(253), levels_254: nested(254), levels_100000: nested(100_000),
  half_an_emoji: 'a😀\ud83d', other_half_in_a_name: { '\ude00': 1 }, two_halves: 'ab\ude00\ud83dc',
}

/** D5: what Python fails the turn for, and Node writes. Only the odd piece changes. */
const ODD: Record<string, string> = {
  bytes_no_text: '"ab\ufffd"', circle: '{"a":1,"self":["[left out: already shown elsewhere in this result]"]}',
  levels_254: `${'['.repeat(253)}"[left out: nested too deeply]"${']'.repeat(253)}`, levels_100000: `${'['.repeat(253)}"[left out: nested too deeply]"${']'.repeat(253)}`,
  half_an_emoji: '"a😀\ufffd"', other_half_in_a_name: '{"\ufffd":1}', two_halves: '"ab\ufffd\ufffdc"',
}
const hostile = { ok: 1, get secret(): never { throw new Error('no') } }
const mute = { toJSON() { throw new Error('no') }, toString() { throw new Error('no') } }

describe('the text of a result', () => {
  test('every value of Python has its twin', () => {
    expect([...Object.keys(RESULTS), 'a_failure'].sort()).toEqual(Object.keys(python.outputs).sort())
    expect(writeOutput({ error: 'boom é <x>' })).toBe(python.outputs['a_failure']!.text)
  })

  test.each(Object.keys(RESULTS))('%s', (name) => {
    const { text, error } = python.outputs[name]!
    expect(error !== undefined).toBe(Object.hasOwn(ODD, name))
    const got = writeOutput({ result: RESULTS[name] })
    expect(got).toBe(text ?? `{"result":${ODD[name]}}`)
    expect(got.isWellFormed()).toBe(true)
  })

  test('numbers with a fraction, and those above 1e21', () => {
    expect(python.floats.length).toBeGreaterThan(2500)
    const wrong = python.floats.filter(([bits, text]) => writeOutput({ v: Buffer.from(bits, 'hex').readDoubleBE() }) !== `{"v":${text}}`)
    expect(wrong).toEqual([])
  })

  // Beside them `Map`, `Set` and `Error` are among the twins above, and what cannot be gone through is under D5.
  // What Python has nothing like, or JavaScript cannot tell: decided here.
  test.each<[string, unknown, string]>([
    ['a whole number that is a float in Python', [2.0, 1e20, 2 ** 53], '[2,100000000000000000000,9007199254740992]'],
    ['a function, without its code', { f: function secret() { return 1 } }, '{"f":"<function secret>"}'],
    ['a symbol', [Symbol('s')], '["Symbol(s)"]'],
    ['what shows no fields', [Promise.resolve(1), new WeakMap()], '["[object Promise]","[object WeakMap]"]'],
    ['a map, a set and an error', [new Map([['a', 1]]), new Set(['b']), new RangeError('no rows')], '[{"a":1},["b"],"no rows"]'],
    ['toJSON', [new URL('http://test/a'), { toJSON: (key: string) => ({ key }) }], '["http://test/a",{"key":"1"}]'],
    ['toJSON that gives nothing', { a: { toJSON: () => undefined } }, '{}'],
    ['a value in a box', [Object(1), Object('a'), Object(false), Object(2n)], '[1,"a",false,2]'],
    ['numbers in a typed array', Float64Array.of(0.5, NaN), '[0.5,NaN]'],
    ['bytes without a view', new TextEncoder().encode('é').buffer, '"é"'],
    ['a date that is none', new Date(NaN), '"Invalid Date"'],
    ['a pattern', /a+/g, '"/a+/g"'],
    ['a hole in a list', Array(2), '[null,null]'],
    ['raw JSON', (JSON as unknown as { rawJSON(text: string): unknown }).rawJSON('2.0'), '2.0'],
    ['objects without a class, or from another realm', [Object.create(null), runInNewContext('({})')], '[{},{}]'],
    ['a field called __proto__', JSON.parse('{"__proto__": 1}'), '{"__proto__":1}'],
  ])('C1: %s', (_, value, text) => expect(writeOutput({ result: value })).toBe(`{"result":${text}}`))

  test('an object that hides a circle behind toJSON ends too', () => {
    const endless = { toJSON: () => ({ again: endless }) }
    const got = writeOutput({ result: endless })
    expect(got.match(/again/g)).toHaveLength(253)
    expect(got).toContain('"again":"[left out: nested too deeply]"}')
  })

  test.each<[string, unknown, string]>([
    ['a getter that throws, beside a good field', { good: 1, bad: hostile }, '{"good":1,"bad":{"ok":1,"secret":"[left out: it could not be read]"}}'],
    ['what has not even a text', [1, mute, 2], '[1,"[left out: it could not be read]",2]'],
    ['a proxy that was revoked', (() => { const { proxy, revoke } = Proxy.revocable({}, {}); revoke(); return [proxy] })(), '["[left out: it could not be read]"]'],
    ['the same object after it threw', [hostile, hostile], '[{"ok":1,"secret":"[left out: it could not be read]"},{"ok":1,"secret":"[left out: it could not be read]"}]'],
    ['the name of a function', [Object.defineProperty(() => 1, 'name', { value: Symbol('x') })], '["<function Symbol(x)>"]'],
    ['a function whose name cannot be read', [Object.defineProperty(() => 1, 'name', { get() { throw new Error('no') } }), 2], '["<function >",2]'],
    ['a key of a map that has no text', new Map<unknown, unknown>([[mute, 1], ['b', 2]]), '{"[left out: it could not be read]":1,"b":2}'],
    ['a list inside itself', (() => { const list: unknown[] = [1]; list.push(list); return list })(), '[1,"[left out: already shown elsewhere in this result]"]'],
  ])('D5: %s does not fail the turn', (_, value, text) => {
    expect(writeOutput({ result: value })).toBe(`{"result":${text}}`)
  })
})

describe('the arguments of a call', () => {
  /** What tells two values apart that `toEqual` takes for one. */
  const plain = (value: unknown): string => JSON.stringify(value, (_, each: unknown) => (typeof each === 'number' && !Number.isFinite(each) ? `<${each}>` : each))
  const nameOf = (text: string | null): string => JSON.stringify(text)?.slice(0, 80) ?? 'null'

  test('are read as Python reads them, and refused with its words', () => {
    const wrong: unknown[] = []
    for (const [text, read, error] of python.arguments) {
      let got: string
      try {
        got = plain(readArguments(text))
      } catch (thrown) {
        got = (thrown as Error).message
      }
      const want = error ?? plain(readJson(read!))
      if (got !== want) wrong.push({ text: nameOf(text), got: got.slice(0, 200), want: want.slice(0, 200) })
    }
    expect(python.arguments.length).toBeGreaterThan(1500)
    expect(wrong).toEqual([])
  })

  test('more than 2,000 levels are refused', () => {
    expect(() => readArguments(`{"a":${'['.repeat(2000)}${']'.repeat(2000)}}`)).toThrow('nested too deeply')
    expect(readArguments(`{"a":${'['.repeat(1999)}${']'.repeat(1999)}}`)).toHaveProperty('a')
  })
})
