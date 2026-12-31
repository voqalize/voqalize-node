/** `format_map` and the text of values against Python 3.12, `parity/generated/text_rules.json`. */
import { describe, expect, test } from 'vitest'
import { FormatError, formatMap } from '../../src/internal/py-format.ts'
import { pyAscii, pyRepr, pyReprValue, pyStr } from '../../src/internal/py-repr.ts'
import { readJson } from '../../src/wire/json.ts'
import { answers, readGenerated } from '../support/python-text.ts'

const data = readGenerated<{
  readonly field_sets: readonly Readonly<Record<string, string>>[]
  readonly formats: readonly { readonly template: string; readonly fields: number; readonly out?: string; readonly error?: true; readonly attribute?: true }[]
  readonly values: readonly { readonly json: string; readonly str: string; readonly repr: string; readonly ascii: string }[]
}>('text_rules.json')

const attempt = (template: string, fields: ReadonlyMap<string, string>): { out: string } | { error: string } => {
  try {
    return { out: formatMap(template, fields) }
  } catch (error) {
    expect(error, template).toBeInstanceOf(FormatError)
    return { error: (error as Error).message }
  }
}

const TOO_WIDE = 'a width or a precision above the limit of 1,048,576 characters'
const TOO_MUCH = 'more padding in all than the limit of 1,048,576 characters'

describe('formatMap', () => {
  test('writes and refuses the same as Python', () => {
    const sets = data.field_sets.map((fields) => new Map(Object.entries(fields)))
    expect(data.formats.filter((each) => each.out !== undefined).length).toBeGreaterThan(8_000)
    expect(data.formats.filter((each) => each.attribute).length).toBeGreaterThan(10)
    const tooWide: string[] = []
    for (const { template, fields, out } of data.formats) {
      const got = attempt(template, sets[fields]!)
      // Approved: Python takes any precision.
      if ('error' in got && got.error === TOO_WIDE && out !== undefined) {
        tooWide.push(template)
        continue
      }
      expect('out' in got ? got.out : undefined, JSON.stringify([template, fields])).toBe(out)
    }
    // In each of them the padding of a field inside makes a precision of eight digits or more.
    expect(tooWide).toHaveLength(7)
  })

  test.each([
    '{secret:{secret}}', '{secret:>{secret}}', '{secret:d}', '{secret[99]}', '{secret[x]}', '{secret!x}', '{secret.x}', '{secret:{secret[0]}}', '{secret:{secret:{secret}}}', '{secret',
  ])('the refusal of %j does not hold the value', (template) => {
    const got = attempt(template, new Map([['secret', 'qqqq 4111']]))
    expect(got).toEqual({ error: expect.not.stringMatching(/q|4/) })
  })

  test('a width or a precision above 1,048,576 is refused, wherever it comes from', () => {
    const fields = new Map([['a', 'x'], ['w', '1048576'], ['v', '1048577']])
    // By its length: a comparison of a million characters that differ takes minutes.
    const wide = attempt('{a:{w}}', fields) as { out?: string }
    expect([wide.out?.length, wide.out === 'x'.padEnd(1_048_576)]).toEqual([1_048_576, true])
    expect(attempt('{a:.{w}}', fields)).toEqual({ out: 'x' })
    for (const template of ['{a:1048577}', '{a:{v}}', '{a:.{v}}', '{a:.1048577}', '{a:{w}0}', '{a:1{a:0>7}}', '{a:999999999999}', '{no:{v}}']) {
      const got = attempt(template, new Map([...fields, ['a', '0']]))
      expect(got, template).toEqual({ error: TOO_WIDE })
    }
  })

  test.each<[string, string, string, string, number]>([
    // At 1,048,576 characters of padding, and one above it.
    ['one field', '{a:1048576}{none}', '{a:1048576}{none:1}', '', 1_048_576],
    ['several fields', '{a:524289}{a:^524289}', '{a:524289}{a:^524290}', 'x', 1_048_578],
    ['a field that is not there', '{none:1048576}', '{none:1048576}{none:1}', 'x', 1_048_576],
    // The zeros before the 9 count, and then 9 is only the width.
    ['the padding inside a format', '{a:{n:0>1048569}}', '{a:{n:0>1048570}}', 'x', 9],
  ])('all padding of one text at the limit and one above it: %s', (_, most, more, a, length) => {
    const fields = new Map([['a', a], ['n', '9']])
    // Its length only: a million characters in a failed test help nobody.
    expect(formatMap(most, fields).length).toBe(length)
    expect(attempt(more, fields)).toEqual({ error: TOO_MUCH })
  })

  test('all padding of one text is limited, so that many wide fields do not use up the memory', () => {
    const fields = new Map([['a', 'x'], ['w', '1048577']])
    expect(attempt('{a:1048576}'.repeat(100_000), fields)).toEqual({ error: TOO_MUCH })
    expect(attempt('{a:524289}{a:^524289}', fields)).toHaveProperty('out')
    expect(attempt('{a:524289}{a:^524289}{a:>2}', fields)).toEqual({ error: TOO_MUCH })
    // The padding of a format inside a field counts, too.
    expect(attempt('{a:{n:0>1048570}}', new Map([...fields, ['n', '9']]))).toEqual({ error: TOO_MUCH })
    // What the values hold themselves is no padding.
    const long = 'y'.repeat(1_000_000)
    expect(attempt('{a}{a}{a:>1000001}', new Map([['a', long]]))).toEqual({ out: `${long}${long} ${long}` })
  })

  test('a number with too many digits is refused, and ends nothing', () => {
    expect(attempt('{a:9223372036854775808}', new Map())).toEqual({ error: 'a number with too many digits' })
  })

  test('long hostile text takes no time', () => {
    const long = 300_000
    expect(attempt('{a:{w}}', new Map([['w', '9'.repeat(long)]]))).toHaveProperty('error')
    expect(attempt('{a:{w}}', new Map([['w', `${'0'.repeat(long)}x`]]))).toHaveProperty('error')
    expect(attempt('{'.repeat(long), new Map())).toEqual({ out: '{'.repeat(long / 2) })
    expect(attempt(`{${'[x'.repeat(long)}`, new Map())).toHaveProperty('error')
    expect(attempt(`{a:${'{'.repeat(long)}`, new Map())).toHaveProperty('error')
  })
})

describe('the text of a value', () => {
  test('is the one of Python', () => {
    for (const { json, str, repr, ascii } of data.values) {
      // The JSON text `-0` is the int 0 in Python, and the number of `-0.0` here: the one text that goes wrong.
      const value = readJson(json.replace(/(?<![\w.+-])-0(?![\w.])/g, '0'))
      expect([pyStr(value), pyReprValue(value), pyAscii(value)], json).toEqual([str, repr, ascii])
    }
  })

  test.each<[unknown, string]>([
    // The owner approved this one: JavaScript cannot tell 2.0 from 2.
    [2.0, '2'], [-0, '-0.0'], [1e20, '100000000000000000000'], [1e21, '1e+21'], [0.0001, '0.0001'], [0.00001, '1e-05'], [-1.5e-7, '-1.5e-07'],
    [undefined, 'None'], [{ a: undefined, b: 1 }, "{'b': 1}"], [[undefined], '[None]'], [{ b: 1, 2: 'x' }, "{'2': 'x', 'b': 1}"],
  ])('%j is %j', (value, expected) => expect(pyStr(value)).toBe(expected))

  test('every character that Python prints is printed, and every one it knows and does not print is escaped', () => {
    const { assigned, printable } = readGenerated<{ assigned: number[]; printable: number[] }>('pyunicode.json')
    const [isAssigned, isPrintable] = [answers(assigned), answers(printable)]
    const wrong: string[] = []
    for (let code = 0; code < 0x110000; code++) {
      const char = String.fromCodePoint(code)
      const [isKnown, expected] = [isAssigned.next().value, isPrintable.next().value]
      const got = pyRepr(char)
      const isEscaped = got.startsWith("'\\") && char !== '\\'
      if (isKnown && isEscaped === expected) wrong.push(code.toString(16))
    }
    expect(wrong).toEqual([])
  })
})
