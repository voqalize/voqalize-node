import { expect, test } from 'vitest'
import { flat } from './support/flat.ts'

test.each<[unknown, unknown]>([
  [1, 2], [1, '1'], [NaN, null], [[], {}], [[1], 1], [[1, 2], [2, 1]], [[[1], 2], [[1, 2]]], [[[]], [[], []]],
  [{ a: 1 }, { b: 1 }], [{ a: 1 }, { a: 2 }], [{ a: 1 }, { a: 1, b: 1 }], [{ a: { b: 1 } }, { a: { c: 1 } }], ['a list of 0', []],
])('%j and %j are not equal', (one, other) => {
  expect(flat(one)).not.toEqual(flat(other))
})
test('equal values are equal, in any order of their keys, and however deep', () => {
  expect(flat({ a: [1, { b: NaN }], c: null })).toEqual(flat({ c: null, a: [1, { b: NaN }] }))
  const deep = (inside: unknown): unknown => {
    for (let i = 0; i < 50_000; i++) inside = [inside]
    return inside
  }
  expect(flat(deep(1))).toEqual(flat(deep(1)))
  expect(flat(deep(1))).not.toEqual(flat(deep(2)))
})
