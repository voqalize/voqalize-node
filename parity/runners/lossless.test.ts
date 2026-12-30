import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as fc from 'fast-check'
import { describe, expect, test } from 'vitest'
import { compareCodePoints, fromHex, JsonNumber, JsonObject, parseJson, stringifyJson, toBigInt, toHex, toPlain } from './lossless.ts'
import { BENCH, generatedPath } from './bench.ts'

const oneLine = (text: string): string => stringifyJson(parseJson(text))

describe('reading and writing keeps', () => {
  test.each([
    '18446744073709551615',
    '9007199254740993',
    '12345678901234567890',
    '-0.0',
    '1e+16',
    '1e-07',
    '2.0',
    'NaN',
    '[Infinity,-Infinity]',
    '{"b":1,"10":2,"2":3}',
    '{"a":1,"a":2}',
    '{"__proto__":{"x":1},"constructor":2}',
    '{"e\u0301":1,"\u00e9":2}',
    '"\\ud83d"',
  ])('%s', (text) => {
    expect(oneLine(text)).toBe(text)
  })

  test('what plain JSON.parse loses', () => {
    for (const text of ['18446744073709551615', '-0.0', '1e+16', '{"b":1,"10":2,"2":3}', '{"a":1,"a":2}']) {
      expect(JSON.stringify(JSON.parse(text)), 'the reason this file exists').not.toBe(text)
    }
    expect(() => JSON.parse('NaN')).toThrow(SyntaxError)
  })

  test('every shared case file, byte for byte', () => {
    const golden = readFileSync(generatedPath('golden', 'frames.json'), 'utf8')
    // Python writes the file with indent=2, except that it keeps [] and {} on one line, as we do.
    expect(stringifyJson(parseJson(golden), { indent: 2 }) + '\n').toBe(golden)

    const dir = join(BENCH, 'cases')
    const files = readdirSync(dir).filter((name) => name.endsWith('.json'))
    expect(files.length).toBeGreaterThan(40)
    for (const name of files) {
      // Laid out by hand, so compare the content: all text without the white space between tokens.
      const text = readFileSync(`${dir}/${name}`, 'utf8')
      const tokens = text.match(/"(?:[^"\\]|\\.)*"|[^\s"]+/g)!.join('')
      expect(oneLine(text), name).toBe(tokens)
    }
  })
})

test('agrees with JSON.parse on everything JSON.parse can hold', () => {
  fc.assert(
    fc.property(fc.json(), (text) => {
      expect(toPlain(parseJson(text))).toStrictEqual(JSON.parse(text))
      expect(JSON.parse(oneLine(text))).toStrictEqual(JSON.parse(text))
    }),
  )
})

test('refuses what JSON.parse refuses, NaN and Infinity aside', () => {
  const near = fc.string({ unit: fc.constantFrom(...'{}[]",:\\ 0123.-+eEtrufalsn\n\t\u0001') , maxLength: 12 })
  fc.assert(
    fc.property(near, (text) => {
      let ok = true
      try {
        JSON.parse(text)
      } catch {
        ok = false
      }
      if (ok) parseJson(text)
      else expect(() => parseJson(text)).toThrow(SyntaxError)
    }),
    { numRuns: 5000 },
  )
})

test('objects answer by key, the last one when it is repeated', () => {
  const o = parseJson('{"a":1,"b":null,"a":2}') as JsonObject
  expect(o.get('a')).toEqual(new JsonNumber('2'))
  expect(o.get('b')).toBeNull()
  expect(o.get('c')).toBeUndefined()
  expect([o.has('b'), o.has('c')]).toEqual([true, false])
})

test('toPlain is what an app would hold: rounded beyond 2^53, number-like keys first', () => {
  const plain = toPlain(parseJson('{"b":9007199254740993,"10":-0.0,"2":NaN}')) as Record<string, number>
  expect(Object.keys(plain)).toEqual(['2', '10', 'b'])
  expect(plain['b']).toBe(9007199254740992)
  expect(Object.is(plain['10'], -0)).toBe(true)
  expect(plain['2']).toBeNaN()
  const proto = toPlain(parseJson('{"__proto__":1}')) as object
  expect(Object.keys(proto)).toEqual(['__proto__'])
})

test('toBigInt keeps 64 bits and refuses a fraction', () => {
  expect(toBigInt(parseJson('18446744073709551615'))).toBe(2n ** 64n - 1n)
  for (const bad of ['1.5', '1e3', 'NaN', '"1"', 'null']) {
    expect(() => toBigInt(parseJson(bad))).toThrow(TypeError)
  }
})

test('JavaScript values are written as Python writes them, or refused', () => {
  expect(stringifyJson([-0, 1e-7, 1e21, 0.1, 2n ** 64n - 1n, NaN, 5])).toBe(
    '[-0.0,1e-07,1e+21,0.1,18446744073709551615,NaN,5]',
  )
  for (const bad of [undefined, () => 1, new Map(), new Date(0), Symbol('x'), { a: undefined }]) {
    expect(() => stringifyJson(bad)).toThrow(TypeError)
  }
})

test("Python's json.dumps styles", () => {
  const value = parseJson('{"\u{1f600}":1,"\uffee":"\u0928\u007f\\n","a":{"d":[1,2],"c":null}}')
  expect(stringifyJson(value, { separators: [', ', ': '], ascii: true })).toBe(
    '{"\\ud83d\\ude00": 1, "\\uffee": "\\u0928\\u007f\\n", "a": {"d": [1, 2], "c": null}}',
  )
  // By code point U+FFEE comes before U+1F600; by UTF-16 unit it would come after.
  expect(stringifyJson(value, { sortKeys: true })).toBe(
    '{"a":{"c":null,"d":[1,2]},"\uffee":"\u0928\u007f\\n","\u{1f600}":1}',
  )
})

test('hex, or an error', () => {
  expect(toHex(fromHex('00ffA1'))).toBe('00ffa1')
  for (const bad of ['0', 'zz', '00 11']) expect(() => fromHex(bad)).toThrow(TypeError)
})

test('keys are ordered by code point, lone surrogates included', () => {
  // As Python's sorted() gives them.
  const sorted = ['', 'a', '\ud7ff', '\ud83d', '\ud83d\ud83d', '\ud83da', '\udc00', '\udc00a', '\ue000', '\ufffd', '\ud83c\udfff', '\ud83d\ude00', '\ud83d\ude00a', '\ud83d\ude01']
  const byPoints = (text: string): string => Array.from(text, (c) => c.codePointAt(0)!.toString(16).padStart(6, '0')).join('')
  const want = sorted.toSorted((a, b) => (byPoints(a) < byPoints(b) ? -1 : 1))
  expect(sorted.toReversed().sort(compareCodePoints)).toEqual(want)
  for (const a of sorted) {
    for (const b of sorted) expect(compareCodePoints(a, b)).toBe(-compareCodePoints(b, a) + 0)
  }
  const text = fc.array(fc.constantFrom('a', '\ud83d', '\ude00', '\ue000', '\uffff', '\ud83c'), { maxLength: 4 }).map((x) => x.join(''))
  fc.assert(
    fc.property(text, text, (a, b) => {
      const [x, y] = [byPoints(a), byPoints(b)]
      expect(Math.sign(compareCodePoints(a, b))).toBe(x < y ? -1 : x > y ? 1 : 0)
    }),
  )
})

test.each([
  [1e-5, '1e-05'],
  [0.00001234, '1.234e-05'],
  [-0.000001, '-1e-06'],
  [0.0001, '0.0001'],
  [0.00012, '0.00012'],
  [1e-10, '1e-10'],
  [5e-324, '5e-324'],
  [1e21, '1e+21'],
])('the JavaScript number %d is written as Python writes the float', (n, want) => {
  expect(stringifyJson(n)).toBe(want)
})

test('a string of 10 MB, plain or full of escapes', () => {
  for (const part of ['x', '\\n', '\\"']) {
    const literal = `"${part.repeat(10_000_000 / part.length)}"`
    expect(parseJson(literal) === JSON.parse(literal)).toBe(true)
  }
  expect(() => parseJson('"' + 'x'.repeat(10_000_000))).toThrow(SyntaxError)
  for (const bad of ['"', '"\\', '"\\"', '"\n"']) expect(() => parseJson(bad)).toThrow(SyntaxError)
})
