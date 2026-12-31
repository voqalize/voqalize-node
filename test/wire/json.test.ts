/** The SDK's JSON against Python's own, `parity/generated/pyjson.json`: thousands of texts, good and bad. */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { generatedPath } from '../../parity/runners/bench.ts'
import { TooDeepError } from '../../src/internal/depth.ts'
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
  test('takes 2,000 levels and no more, where Python takes some thousands more', () => {
    const { in: deepest, error } = data.loads.at(-1)!
    expect([deepest.length, error]).toEqual([2 * 9993, undefined])
    expect(attempt(deepest)).toBe('refused')
    const text = (levels: number, inside: string): string => '[{"a":'.repeat(levels / 2) + inside + '}]'.repeat(levels / 2)
    for (const inside of ['1', 'NaN', '"["', '"\\\\"', '"\\"[{"', '[[],[],{}]']) {
      expect(attempt(text(inside.startsWith('[[') ? 1_998 : 2_000, inside)), inside).not.toBe('refused')
      expect(attempt(`[${text(2_000, inside)}]`), inside).toBe('refused')
    }
    // Brackets in a string are not levels, and closed ones do not add up.
    expect(attempt(`"${'['.repeat(30_000)}"`)).not.toBe('refused')
    expect(attempt(`["\\"${'['.repeat(30_000)}", NaN]`)).not.toBe('refused')
    expect(attempt(`[${'[],{},'.repeat(5_000)}{}]`)).not.toBe('refused')
  })
  test('NaN comes back wherever it stands, and as nothing else', () => {
    expect(readJson('NaN')).toBeNaN()
    expect(readJson('[NaN, {"a": NaN, "b": [Infinity, -Infinity, "NaN"]}, null]')).toEqual([NaN, { a: NaN, b: [Infinity, -Infinity, 'NaN'] }, null])
    const named = readJson('{"__proto__": NaN}') as object
    expect(Object.entries(named)).toEqual([['__proto__', NaN]])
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
  test.each<[string, unknown]>([
    ['empty ones', [[], {}, [[]], { a: {} }, '', 0, false, null]],
    ['holes and undefined', [undefined, , 1, undefined]],
    ['only undefined', { a: undefined, b: undefined }],
    ['boxes', [Object(1), Object('a'), Object(false)]],
    ['toJSON gets its key', { a: { toJSON: (key: string) => `${key}!` }, b: [{ toJSON: (key: unknown) => [key] }] }],
    ['toJSON that gives undefined', { a: { toJSON: () => undefined }, b: [{ toJSON: () => undefined }], c: 1 }],
    ['a function with a toJSON', { a: Object.assign(() => 1, { toJSON: () => 2 }) }],
    ['the same object twice', ((same) => [same, same, { same }])({ a: 1 })],
    ['a field called __proto__', JSON.parse('{"__proto__":{"a":1}}')],
    ['what is inherited', Object.assign(Object.create({ far: 1 }) as object, { near: 2 })],
    ['half pairs in names', { '\ud800': '\udc00' }],
    ['bytes', { a: new Uint8Array([1, 2]) }],
    ['whole numbers in the order of JavaScript', { b: 1, 2: 1, 1: 1 }],
    ['text that JSON.rawJSON made', [(JSON as unknown as { rawJSON: (text: string) => unknown }).rawJSON('12345678901234567890')]],
  ])('is JSON.stringify for %s', (_name, value) => {
    expect(writeJson(value)).toBe(JSON.stringify(value))
  })
  test('a value that holds itself is refused as that, and without its names', () => {
    const ring: Record<string, unknown> = { secret: 1 }
    ring['secret'] = [ring]
    expect(() => writeJson(ring, 'data')).toThrow(new TypeError('data contains itself'))
  })
  test('a big whole number in a box is refused as one without', () => {
    expect(() => writeJson([Object(1n)], 'data')).toThrow('data holds a bigint, which is not a JSON value')
  })
  test('levels that toJSON makes count, also when it never ends', () => {
    const endless = { toJSON: (): unknown => [endless] }
    expect(() => writeJson(endless, 'data')).toThrow('data is nested too deeply: at most 2,000 levels are allowed')
  })
})

describe('the stack of the caller can be used up', () => {
  const used = (): never => {
    throw new RangeError('Maximum call stack size exceeded')
  }
  afterEach(() => vi.restoreAllMocks())

  test.each(['1', '[NaN]'])('while %s is read', (text) => {
    vi.spyOn(JSON, 'parse').mockImplementation(used)
    expect(() => readJson(text, 'data')).toThrow(new TooDeepError('the stack ran out on data'))
  })
  test('while the second reader runs', () => {
    const { parse } = JSON
    vi.spyOn(JSON, 'parse').mockImplementationOnce((text) => parse(text)).mockImplementationOnce(used)
    expect(() => readJson('[NaN]', 'data')).toThrow(new TooDeepError('the stack ran out on data'))
  })
  test('while something is written, and another error stays itself', () => {
    expect(() => writeJson({ a: { toJSON: used } }, 'data')).toThrow(new TooDeepError('the stack ran out on data'))
    const own = new RangeError('mine')
    expect(() => writeJson({ toJSON: () => { throw own } }, 'data')).toThrow(own)
  })
})

/** Below, a test fails when a function of ours calls itself for each level: this stack has no room for that. */
test('2,000 levels need no stack of their own', () => {
  const script = `
    import { z } from 'zod'
    import { AppEvents, defineAction, defineEvent } from './src/index.ts'
    import { readJson, writeJson } from './src/wire/json.ts'
    const nested = (levels, isArray) => { let value = NaN; for (let i = 0; i < levels; i++) value = isArray ? [value] : { a: value }; return value }
    for (const isArray of [true, false]) {
      const value = nested(2000, isArray)
      const text = writeJson(value)
      if (writeJson(readJson(text)) !== text) throw new Error('not the same')
      const plain = readJson(text.replace('NaN', '1').slice(isArray ? 2 : 10, isArray ? -2 : -2))
      const fields = z.object({ tree: z.unknown(), either: z.union([z.object({ no: z.string() }), z.record(z.string(), z.unknown()), z.array(z.unknown())]) })
      defineAction('show', fields)({ tree: plain, either: plain })
      const event = new AppEvents(defineEvent('moved', fields)).parse({ type: 'ui-event', data: { event: 'moved', payload: { tree: plain, either: plain } }, id: null })
      if (event === null) throw new Error('the event was dropped')
    }
    console.log('done')`
  const out = execFileSync(process.execPath, ['--stack-size=200', '--input-type=module', '-e', script], { encoding: 'utf8' })
  expect(out).toBe('done\n')
}, 30_000)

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
