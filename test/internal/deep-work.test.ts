/** A value that is deep and large takes time for its size, not for its size times its depth. */
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { AppEvents, defineEvent, RTVIType } from '../../src/index.ts'
import { pyReprValue } from '../../src/internal/py-repr.ts'
import { badNumber } from '../../src/internal/refusals.ts'
import { complete, type JsonSchema } from '../../src/internal/standard-schema.ts'
import { StagePageEvents } from '../../src/stage/index.ts'
import { captureLogs } from '../support/session.ts'
import { workOf } from '../support/work.ts'

const DEPTH = 1_000
const down = (depth: number, value: unknown, beside: unknown[] = []): unknown => {
  let at = value
  for (let i = 0; i < depth; i++) at = [...beside, at]
  return at
}
/** Each with about 20,000 values. */
const SHAPES: [string, unknown][] = [
  ['many deep ones', Array.from({ length: 20 }, () => down(DEPTH, 'x'))],
  ['numbers at the bottom', down(DEPTH, Array(20_000).fill(1))],
  ['lists at the bottom', down(DEPTH, Array.from({ length: 20_000 }, () => []))],
  ['some at each level', down(DEPTH, 'x', Array(20).fill(1))],
  ['objects', down(DEPTH, Array.from({ length: 5_000 }, () => ({ a: { b: 1 } })))],
]
/** About ten times what is needed. With a copy for each level it is 1 to 80 million. */
const LIMIT = 1_000_000

const event = (name: string, payload: unknown) => ({ type: RTVIType.UI_EVENT, id: null, data: { event: name, payload } })

describe.each(SHAPES)('%s', (_, u) => {
  test('an app event, also with a number that must be looked up in the schema', () => {
    const root: JsonSchema = { type: 'object', properties: { u: {}, big: { type: 'number' } } }
    expect(workOf(() => expect(badNumber({ big: 2 ** 60, u }, root)).toBeNull())).toBeLessThan(LIMIT)
    const Any = new AppEvents(defineEvent('any', z.object({ u: z.unknown(), big: z.number() })))
    expect(workOf(() => expect(Any.parse(event('any', { u, big: 2 ** 60 }))).not.toBeNull())).toBeLessThan(LIMIT)
  })

  test('an event of Stage', () => {
    const payload = { name: 'cart.set', data: { u } }
    expect(workOf(() => expect(StagePageEvents.parse(event('stage_event', payload))).not.toBeNull())).toBeLessThan(LIMIT)
  })

  test('the payload of an action, and a value as Python prints it', () => {
    expect(workOf(() => expect(complete({ u }, {}, {})).toEqual({ u }))).toBeLessThan(LIMIT)
    expect(workOf(() => pyReprValue(u))).toBeLessThan(LIMIT)
  })
})

test('the path of what is refused is whole, however deep', () => {
  const root: JsonSchema = { type: 'object', properties: { u: {} } }
  expect(badNumber({ u: down(3, { page: 2 ** 60 }, [1]) }, root)).toMatch(/^'u\.1\.1\.1\.\*' is a whole number/)
  expect(() => complete({ u: down(3, { mine: NaN }, [1]) }, root, root)).toThrow('u.1.1.1.mine is NaN, which JSON cannot carry')
})

test('most values are not looked up in the schema: only a large number and what is not finite', () => {
  let looks = 0
  const root = { type: 'object', get properties() { looks++; return { u: {} } } } as JsonSchema
  badNumber({ u: Array(1_000).fill([1, 'x', null, true]) }, root)
  expect(looks).toBe(0)
  expect(badNumber({ u: Infinity }, { type: 'object', properties: { u: { type: 'number' } } })).toMatch(/^'u' is NaN or an infinity/)
})

describe('a union that holds itself', () => {
  const N = { $ref: '#/$defs/N' }
  const option = (t: string) => ({ type: 'object', properties: { inner: N, t: { const: t }, [`only_${t}`]: {} }, required: ['t'] })
  const root: JsonSchema = {
    type: 'object', properties: { n: N },
    $defs: { N: { anyOf: [option('a'), option('b'), { type: 'null' }] } },
  }

  test('looks at each level a few times, not twice as often as at the one above', () => {
    let looks = 0
    let n: object | null = null
    for (let i = 0; i < 500; i++) n = { inner: n, get t() { looks++; return 'b' } }
    let left = complete({ n }, root, root) as { n: object }['n'] | null
    left = (left as { n: object }).n
    let levels = 0
    for (; left !== null; left = (left as { inner: object | null }).inner) levels++
    expect(levels).toBe(500)
    expect(looks).toBeLessThan(500 * 10)
  })

  test('the right option is found at each level', () => {
    const n = { inner: { inner: { t: 'b' }, t: 'b' }, t: 'a' }
    expect(complete({ n }, root, root)).toEqual({
      n: { inner: { inner: { inner: null, t: 'b', only_b: null }, t: 'b', only_b: null }, t: 'a', only_a: null },
    })
  })

  test('and a value that holds itself is refused, not gone through for ever', () => {
    const n: Record<string, unknown> = { t: 'b' }
    n['inner'] = n
    expect(() => complete({ n }, root, root)).toThrow('n.inner contains itself')
  })
})

test('the payload of an action, deep in fields that its schema names', () => {
  const root: JsonSchema = { type: 'object', properties: { a: { $ref: '#' } } }
  let a: object | null = null
  for (let i = 0; i < 1_900; i++) a = { a }
  // About 12,000. With a copy of the path for each level it is some millions.
  expect(workOf(() => complete(a, root, root))).toBeLessThan(200_000)
})

test('what a schema leaves open is not gone through to find an option of a union', () => {
  let looks = 0
  const u = { get x() { looks++; return 1 } }
  const root: JsonSchema = { anyOf: [{ type: 'object', properties: { u: true } }, { type: 'null' }] }
  complete({ u }, root, root)
  expect(looks).toBe(1)
})

test('each place of a schema is worked out once, however many numbers a page sends there', () => {
  let looks = 0
  const option = (i: number) => ({ type: 'object', get properties() { looks++; return { kind: { const: `k${i}` }, price: { type: 'number' } } } })
  const root: JsonSchema = { type: 'object', properties: { items: { type: 'array', items: { anyOf: Array.from({ length: 30 }, (_, i) => option(i)) } } } }
  const looksFor = (item: (i: number) => unknown): number => {
    looks = 0
    expect(badNumber({ items: Array.from({ length: 1_000 }, (_, i) => item(i)) }, root)).toBeNull()
    return looks
  }
  expect(looksFor(() => ({ kind: 'k29', price: 1e22 }))).toBeLessThan(30 * 20)
  // Names that the page makes up are one place, too.
  expect(looksFor((i) => ({ [`x${i}`]: Infinity }))).toBeLessThan(30 * 20)
})

test('the name of an event that the brain does not know is at DEBUG, and nowhere above', () => {
  const logs = captureLogs()
  expect(new AppEvents().parse(event('what the app chose', {}))).toBeNull()
  logs.stop()
  expect(logs.lines.map(({ level, message }) => `${level} ${message}`)).toEqual([
    'WARNING no app event answers to what the app sent; the app knows an act this brain does not',
    "DEBUG no app event answers to 'what the app chose'; the app knows an act this brain does not",
  ])
})
