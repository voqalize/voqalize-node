/** Which option of a union a value takes: it decides the fields the app gets, and which ones are unknown. */
import { describe, expect, test } from 'vitest'
import { complete, resolve, shapeOf, unknownFields, type JsonSchema } from '../../src/internal/standard-schema.ts'

const S = { type: 'string' }
const N = { type: 'number' }
/** An option that is known by the field `mark`, which `complete` adds as null. */
const marked = (mark: string, properties: JsonSchema, more: JsonSchema = {}): JsonSchema => ({
  type: 'object', properties: { ...properties, [mark]: S }, additionalProperties: false, ...more,
})
const taken = (value: unknown, first: JsonSchema, second: JsonSchema, word = 'anyOf', root: JsonSchema = {}): string => {
  const done = complete(value, { [word]: [first, second] }, root) as object
  return ['one', 'two'].find((mark) => mark in done) ?? 'none'
}

describe('the option of a union', () => {
  test.each<[string, unknown, JsonSchema, JsonSchema]>([
    ['by a constant', { k: 'b' }, { k: { const: 'a' } }, { k: { const: 'b' } }],
    ['by an enum', { k: 'b' }, { k: { enum: ['a'] } }, { k: { enum: ['b', 'c'] } }],
    ['by its type', { k: 5 }, { k: S }, { k: N }],
    ['by one of two types', { k: null }, { k: S }, { k: { type: ['string', 'null'] } }],
    ['by whole numbers', { k: 1.5 }, { k: { type: 'integer' } }, { k: N }],
    ['by a list of whole numbers', { k: [1, 'x'] }, { k: { type: 'array', items: { type: 'integer' } } }, { k: { type: 'array' } }],
    ['by the places of a tuple', { k: ['a', 1] }, { k: { type: 'array', prefixItems: [N, N] } }, { k: { type: 'array', prefixItems: [S, N] } }],
    ['by an inner union', { k: true }, { k: { anyOf: [S, N] } }, { k: { oneOf: [S, { type: 'boolean' }] } }],
    ['by every part of allOf', { k: 'b' }, { k: { allOf: [S, { const: 'a' }] } }, { k: { allOf: [S, { const: 'b' }] } }],
    ['by an inner object', { k: { x: 1 } }, { k: marked('m', { x: S }) }, { k: marked('m', { x: N }) }],
    ['by what $ref points to', { k: 1 }, { k: { $ref: '#/$defs/text' } }, { k: { $ref: '#/$defs/number' } }],
    ['by the text of a Date', { k: new Date(0) }, { k: N }, { k: S }],
  ])('%s', (_, value, first, second) => {
    const root = { $defs: { text: S, number: N } }
    for (const word of ['anyOf', 'oneOf']) {
      expect(taken(value, marked('one', first), marked('two', second), word, root)).toBe('two')
      expect(taken(value, marked('two', second), marked('one', first), word, root)).toBe('two')
    }
  })

  test('a whole number is an integer, and the first that fits is taken', () => {
    expect(taken({ k: 2 }, marked('one', { k: { type: 'integer' } }), marked('two', { k: N }))).toBe('one')
    expect(taken({ k: [1] }, marked('one', { k: { type: 'array', items: N } }), marked('two', { k: { type: 'array' } }))).toBe('one')
  })

  test('a required field that is missing or undefined rules one out; one of the prototype is missing', () => {
    const [first, second] = [marked('one', { k: S }, { required: ['k'] }), marked('two', { k: S })]
    expect(taken({}, first, second)).toBe('two')
    expect(taken({ k: undefined }, first, second)).toBe('two')
    expect(taken({ k: 'x' }, first, second)).toBe('one')
    expect(taken({}, marked('one', {}, { required: ['toString'] }), second)).toBe('two')
  })

  test('a field it does not have rules one out, unless it is undefined', () => {
    expect(taken({ b: 1 }, marked('one', { a: N }), marked('two', { b: N }))).toBe('two')
    expect(taken({ b: undefined }, marked('one', { a: N }), marked('two', { b: N }))).toBe('one')
  })

  test('none fits: the value goes as it is, without added fields', () => {
    expect(complete({ k: 1, deep: { a: 1 } }, { anyOf: [marked('one', { k: S }), S] }, {})).toEqual({ k: 1, deep: { a: 1 } })
  })

  test('a $ref to a union, and a union inside one', () => {
    const root = { $defs: { either: { anyOf: [marked('one', { k: S }), { oneOf: [marked('two', { k: N })] }] } } }
    expect(complete({ k: 1 }, { $ref: '#/$defs/either' }, root)).toEqual({ k: 1, two: null })
  })
})

test('a $ref is followed to the root, through escaped names, and to nothing', () => {
  const root = { $defs: { 'a/b~c d': S }, x: N }
  expect(resolve({ $ref: '#' }, root)).toBe(root)
  expect(resolve({ $ref: '#/$defs/a~1b~0c%20d' }, root)).toBe(S)
  expect(resolve({ $ref: '#/$defs/none/deeper' }, root)).toEqual({})
  expect(resolve({ $ref: '#/toString' }, root)).toEqual({})
})

describe('what an object may hold', () => {
  test.each<[string, JsonSchema, JsonSchema | null]>([
    ['only its fields', { type: 'object', properties: { a: S } }, null],
    ['only its fields, said', { properties: { a: S }, additionalProperties: false }, null],
    ['anything more', { properties: { a: S }, additionalProperties: true }, {}],
    ['more of one kind', { properties: { a: S }, unevaluatedProperties: N }, N],
    ['names of a pattern', { properties: { a: S }, patternProperties: { x: N } }, {}],
    ['what a part allows', { allOf: [{ properties: { a: S } }, { type: 'object', additionalProperties: N }] }, N],
    ['anything, for it names nothing', { type: 'object' }, {}],
    ['nothing, said by no properties', { type: 'object', properties: {} }, null],
    ['nothing, said by false', { type: 'object', additionalProperties: false }, null],
    ['anything, for it is no object', { type: 'string' }, {}],
  ])('%s', (_, node, expected) => expect(shapeOf(node, {}).rest).toEqual(expected))

  test('allOf joins the fields and the required names, and what is no schema in it is passed over', () => {
    const shape = shapeOf({ allOf: [{ properties: { a: S }, required: ['a'] }, 5, null], properties: { b: true }, required: ['b'] }, {})
    expect([shape.type, [...shape.fields], [...shape.required]]).toEqual(['object', [['a', S], ['b', {}]], ['a', 'b']])
  })

  test('unknown fields are told, one that is undefined is not', () => {
    const closed = { type: 'object', properties: { a: S } }
    expect(unknownFields({ a: 1, b: 1, c: undefined }, closed)).toEqual(['b'])
    expect(unknownFields({ b: 1 }, { ...closed, additionalProperties: true })).toEqual([])
  })
})
