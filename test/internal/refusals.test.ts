/** Which number of the page is refused, by all that the schema says about its place. */
import { expect, test } from 'vitest'
import { badNumber, reasonAt } from '../../src/internal/refusals.ts'
import type { JsonSchema } from '../../src/internal/standard-schema.ts'

const LONG = 'a whole number beyond 2^53, which JavaScript cannot hold exactly: send long ids as text'
const root = (properties: object): JsonSchema => ({ type: 'object', properties })
const NUMBER = { type: 'number' }

test('the places of a tuple have a type each, and what follows them the one of `items`', () => {
  const pair = root({ pair: { type: 'array', prefixItems: [NUMBER, { type: 'integer' }], items: NUMBER } })
  expect(badNumber({ pair: [1e22, 1, 1e22, 1e22] }, pair)).toBeNull()
  expect(badNumber({ pair: [1e22, 1e22, 1] }, pair)).toBe(`'pair.1' is ${LONG}`)
  // The library passed it on, so a number after the last place counts as well.
  const closed = root({ pair: { type: 'array', prefixItems: [NUMBER], items: false } })
  expect(badNumber({ pair: [1, 1e22] }, closed)).toBeNull()
  expect(badNumber({ pair: [1, 1e22] }, closed, { pair: [1, 1e22] })).toBe(`'pair.1' is ${LONG}`)
})

test('every option of a long union counts', () => {
  const options = [...Array.from({ length: 200 }, (_, i) => ({ const: `k${i}`, type: 'string' })), NUMBER]
  expect(badNumber({ v: 1e22 }, root({ v: { anyOf: options.slice(200) } }))).toBeNull()
  expect(badNumber({ v: 1e22 }, root({ v: { anyOf: options } }))).toBe(`'v' is ${LONG}`)
  const rows = Array.from({ length: 200 }, (_, i) => root({ [`f${i}`]: NUMBER }))
  const v = { f199: 1e22 }
  expect(badNumber({ v }, root({ v: { anyOf: rows } }), { v })).toBeNull()
})

test('a field that the library dropped is nothing to refuse, also one named like a method of every object', () => {
  for (const name of ['more', 'constructor', 'toString']) {
    expect(badNumber({ [name]: 1e22 }, root({ a: NUMBER }), { a: 1 })).toBeNull()
    expect(badNumber({ [name]: 1e22 }, root({ a: NUMBER }), { [name]: 1e22 })).toBe(`'*' is ${LONG}`)
  }
})

test('the reason at one place names a long whole number', () => {
  expect(reasonAt(['a'], { a: 2 ** 60 }, root({ a: { type: 'integer' } }))).toBe(`'a' is ${LONG}`)
})

const BIG = 2 ** 60
test('sets of nodes whose numbers read alike are different places', () => {
  // The nodes f0 to f12 get the numbers 1 to 13: u is 1 and 12, v is 11 and 2.
  const fields = Array.from({ length: 13 }, (_, i) => [`f${i}`, { type: i === 0 || i === 11 ? 'number' : 'string' }] as const)
  const defs = Object.fromEntries(fields)
  const f = (i: number) => defs[`f${i}`]!
  const root = { anyOf: [
    { type: 'object', properties: { ...defs, u: f(0), v: f(10) } },
    { type: 'object', properties: { u: f(11), v: f(1) } },
  ] }
  const seen = Object.fromEntries(fields.map(([name, { type }]) => [name, type === 'number' ? BIG : []]))
  expect(badNumber({ ...seen, u: BIG }, root)).toBeNull()
  expect(badNumber({ ...seen, u: BIG, v: BIG }, root)).toMatch(/^'v' is a whole number/)
})
test('the first item of a list and a field named 0 are different places', () => {
  const x = { anyOf: [{ type: 'array', items: { type: 'number' } }, { type: 'object', properties: { 0: { type: 'string' } } }] }
  const root = { type: 'object', properties: { x: { type: 'array', items: x } } }
  expect(badNumber({ x: [[BIG], { 0: BIG }] }, root)).toMatch(/^'x\.1\.0' is a whole number/)
})
