/** The SDK's JSON against Python's own, `parity/generated/pyjson.json`: thousands of texts, good and bad. */
import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { generatedPath } from '../../parity/runners/bench.ts'
import { pyStrip } from '../../src/internal/py-space.ts'
import { readJson, writeJson } from '../../src/wire/json.ts'

interface Data {
  readonly loads: readonly { readonly in: string; readonly out?: string; readonly error?: true }[]
  readonly floats: readonly { readonly bits: string; readonly out: string }[]
  readonly strings: readonly { readonly cps: readonly number[]; readonly out: string }[]
  readonly isspace: readonly number[]
}
const data = JSON.parse(readFileSync(generatedPath('pyjson.json'), 'utf8')) as Data

const attempt = (text: string): { value: unknown } | 'refused' => {
  try {
    return { value: readJson(text) }
  } catch (error) {
    expect(error).toBeInstanceOf(SyntaxError)
    expect((error as Error).cause).toBeUndefined()
    return 'refused'
  }
}

/** Python reads `-0` as the whole number 0. A JavaScript number keeps the sign, which only `Object.is` shows. */
function sameZero(value: unknown): unknown {
  if (value === 0) return 0
  if (Array.isArray(value)) return value.map(sameZero)
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sameZero(item)]))
}

describe('reading', () => {
  test('takes and refuses the texts that Python does, and gives the same values', () => {
    expect(data.loads.filter((each) => each.error).length).toBeGreaterThan(500)
    // The last text is the deepest one that Python reads: too deep for the comparison here.
    for (const each of data.loads.slice(0, -1)) {
      const got = attempt(each.in)
      const note = JSON.stringify(each.in.slice(0, 80))
      if (each.error) expect(got, note).toBe('refused')
      // Python's own spelling of what it read is plain JSON but for the three words.
      else expect(got !== 'refused' && { value: sameZero(got.value) }, note).toStrictEqual({ value: sameZero(readJson(each.out!)) })
    }
  })
  test('goes as deep as Python and no deeper', () => {
    const deepest = data.loads.at(-1)!.in
    expect(attempt(deepest)).not.toBe('refused')
    expect(attempt(`[${deepest}]`)).toBe('refused')
    expect(attempt(`{"a":${'{"a":'.repeat(9992)}1${'}'.repeat(9993)}`)).not.toBe('refused')
    expect(attempt(`{"a":${'{"a":'.repeat(9993)}1${'}'.repeat(9994)}`)).toBe('refused')
    // Brackets in a string are not depth.
    expect(attempt(`"${'['.repeat(30_000)}"`)).not.toBe('refused')
  })
  test('a word joins nothing that stands beside it', () => {
    for (const text of ['1NaN', '-NaN', '1Infinity', '--Infinity', 'NaN1', 'NaNNaN', '{NaN:1}', '"a"NaN', '1e9999NaN', 'nan', '+Infinity']) {
      expect(attempt(text), text).toBe('refused')
    }
    expect(readJson('[1e99999, NaN]')).toEqual([Infinity, NaN])
  })
  test('takes no quadratic time on a text of a megabyte', () => {
    const began = performance.now()
    for (const text of [`NaN${'"\\'.repeat(400_000)}`, `NaN"${'\\"'.repeat(500_000)}`, 'NaN'.repeat(300_000), '['.repeat(1_000_000), `${'1'.repeat(4299)} `.repeat(230)]) {
      expect(attempt(text)).toBe('refused')
    }
    // Quadratic would be minutes; this leaves room for a busy machine.
    expect(performance.now() - began).toBeLessThan(5000)
  })
})

describe('writing', () => {
  test('strings read back as Python reads its own', () => {
    for (const each of data.strings) {
      // Python tells half pairs beside each other from a whole one, and JavaScript does not.
      const text = each.cps.map((point) => String.fromCodePoint(point)).join('')
      expect(readJson(writeJson(text))).toBe(text)
      expect(readJson(each.out)).toBe(text)
    }
  })
  test('floats keep every bit, and NaN and the infinities their Python names', () => {
    for (const each of data.floats) {
      const number = Buffer.from(each.bits, 'hex').readDoubleBE()
      // JSON.stringify writes -0 as 0, an approved difference.
      expect(readJson(writeJson(number)), each.out).toBe(Object.is(number, -0) ? 0 : number)
      if (!Number.isFinite(number)) expect(writeJson(number)).toBe(each.out)
      expect(readJson(each.out)).toBe(number)
    }
  })
  test('is JSON.stringify for everything else', () => {
    const value = { b: [1, null, { c: undefined }], a: 'NaN', d: new Date(0), '"': '\u2028' }
    expect(writeJson(value)).toBe(JSON.stringify(value))
  })
})

test('pyStrip removes what Python calls a space, and nothing else', () => {
  const spaces = new Set(data.isspace)
  for (let point = 0; point <= 0xffff; point++) {
    const char = String.fromCharCode(point)
    expect(pyStrip(`${char}x${char}`) === 'x', point.toString(16)).toBe(spaces.has(point))
  }
  expect(Math.max(...spaces)).toBeLessThan(0xffff)
  expect(pyStrip(' \t a b \n')).toBe('a b')
  expect(pyStrip(' \t ')).toBe('')
})
