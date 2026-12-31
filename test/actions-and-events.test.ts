/** Actions and app events beyond Python's tests: depth, unions, other libraries, and what is refused. */
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { AppEvents, defineAction, defineEvent, RTVIType, type Schema } from '../src/index.ts'
import { tool } from '../src/voice/index.ts'
import { captureLogs, settled } from './support/session.ts'

/** A schema of no library: it takes any value, and gives the JSON Schema it was made with. */
const handMade = <T = Record<string, unknown>>(json: object, validate: (value: unknown) => unknown = (value) => ({ value })): Schema<T, T> => ({
  '~standard': {
    version: 1,
    vendor: 'none',
    validate: validate as Schema<T, T>['~standard']['validate'],
    jsonSchema: { input: () => ({ ...json }), output: () => ({ ...json }) },
  },
})

const keys = (value: unknown): string[] => Object.keys(value as object)

describe('an action', () => {
  test('sends every field at every depth, in the order of the schema', () => {
    const Row = z.object({ id: z.string(), price: z.number().optional(), tags: z.array(z.string()).optional() })
    const Show = defineAction('show', z.object({
      title: z.string().optional(), rows: z.array(Row), by: z.record(z.string(), Row), pair: z.tuple([Row, z.string()]),
    }))
    const { payload } = Show({ pair: [{ id: 'c' }, 'x'], by: { k: { id: 'b' } }, rows: [{ price: 2, id: 'a' }] })
    expect(payload).toEqual({
      title: null,
      rows: [{ id: 'a', price: 2, tags: null }],
      by: { k: { id: 'b', price: null, tags: null } },
      pair: [{ id: 'c', price: null, tags: null }, 'x'],
    })
    expect(keys(payload)).toEqual(['title', 'rows', 'by', 'pair'])
    expect(keys((payload['rows'] as object[])[0])).toEqual(['id', 'price', 'tags'])
  })

  test('fills the option of a union that was meant, and follows a schema that holds itself', () => {
    const Node = z.object({ name: z.string(), note: z.string().optional(), get children() { return z.array(Node) } })
    const Show = defineAction('show', z.object({
      item: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('text'), text: z.string().optional() }),
        z.object({ kind: z.literal('picture'), url: z.string(), alt: z.string().optional() }),
      ]),
      either: z.union([z.string(), z.object({ n: z.int(), m: z.int().optional() }), z.null()]),
      tree: Node,
      named: z.object({ x: z.int().optional() }).meta({ id: 'Named' }).nullable(),
    }))
    expect(Show({
      item: { kind: 'picture', url: 'u' }, either: { n: 1 }, tree: { name: 'a', children: [{ name: 'b', children: [] }] }, named: {},
    }).payload).toEqual({
      item: { kind: 'picture', url: 'u', alt: null },
      either: { n: 1, m: null },
      tree: { name: 'a', note: null, children: [{ name: 'b', note: null, children: [] }] },
      named: { x: null },
    })
  })

  test('takes what the schema makes of the fields, and copies it', () => {
    const Show = defineAction('show', z.object({ n: z.coerce.number(), any: z.unknown() }))
    const any = { list: [1] }
    const { payload } = Show({ n: '5', any })
    any.list.push(2)
    expect(payload).toEqual({ n: 5, any: { list: [1] } })
  })

  test('may hold fields without a name of their own when the schema says so', () => {
    const Loose = defineAction('loose', z.looseObject({ a: z.string() }))
    expect(Loose({ a: 'x', b: 1 }).payload).toEqual({ a: 'x', b: 1 })
  })

  test('says which field does not fit', () => {
    const Show = defineAction('show', z.object({ rows: z.array(z.object({ id: z.string() })) }))
    expect(() => Show({ rows: [{ id: 'a' }, { id: 1 }] } as never)).toThrow(/^show: rows\.1\.id: /)
    expect(() => Show(undefined as never)).toThrow(TypeError)
    expect(() => Show(null as never)).toThrow(TypeError)
    expect(() => Show({ rows: [], hasOwnProperty: 1 } as never)).toThrow("show: there is no field 'hasOwnProperty'")
    expect(() => Show(JSON.parse('{"rows": [], "__proto__": 1}') as never)).toThrow("show: there is no field '__proto__'")
  })

  test.each([
    ['a Map', new Map(), 'any is a Map, which JSON cannot carry'],
    ['a Set in a list', [new Set()], 'any.0 is a Set, which JSON cannot carry'],
    ['a promise', Promise.resolve(), 'any is a Promise, which JSON cannot carry'],
    ['bytes', new Uint8Array(1), 'any is a Uint8Array, which JSON cannot carry'],
    ['a bigint', { a: 1n }, 'any.a is a bigint, which JSON cannot carry'],
    ['a function', () => {}, 'any is a function, which JSON cannot carry'],
    ['a symbol', Symbol('x'), 'any is a symbol, which JSON cannot carry'],
    ['NaN', NaN, 'any is NaN, which JSON cannot carry'],
    ['Infinity', [[-Infinity]], 'any.0.0 is -Infinity, which JSON cannot carry'],
  ])('refuses %s', (_, any, message) => {
    const Show = defineAction('show', z.object({ any: z.unknown() }))
    expect(() => Show({ any })).toThrow(new TypeError(`show: ${message}`))
  })

  test('refuses what holds itself, and takes one value twice', () => {
    const Show = defineAction('show', z.object({ any: z.unknown() }))
    const any: Record<string, unknown> = {}
    expect(Show({ any: [any, any] }).payload).toEqual({ any: [{}, {}] })
    any['me'] = any
    expect(() => Show({ any })).toThrow(new TypeError('show: any.me contains itself'))
  })

  test('writes a date and a class of yours as JSON.stringify does', () => {
    const Show = defineAction('show', z.object({ any: z.unknown() }))
    class Money { amount = 5; currency = 'INR' }
    const any = [new Date(0), new Money(), undefined, { gone: undefined }]
    expect(Show({ any }).payload).toEqual({ any: JSON.parse(JSON.stringify(any)) })
  })
})

describe('any library will do', () => {
  test('with references, allOf and fields named like parts of every object', () => {
    const Show = defineAction('show', handMade({
      $ref: '#/definitions/Top~1Level',
      definitions: {
        'Top/Level': { allOf: [{ $ref: '#/definitions/Base' }, { type: 'object', properties: { constructor: { type: 'string' } } }] },
        Base: { type: 'object', properties: { ['__proto__']: { type: 'string' }, a: { type: 'array', items: { $ref: '#/definitions/Leaf' } } } },
        Leaf: { type: 'object', properties: { x: {}, toString: {} } },
      },
    }))
    const { payload } = Show(JSON.parse('{"__proto__": "p", "a": [{"x": 1}]}') as Record<string, unknown>)
    expect(Object.entries(payload)).toEqual([['__proto__', 'p'], ['a', [{ x: 1, toString: null }]], ['constructor', null]])
    expect(Object.getPrototypeOf(payload)).toBe(Object.prototype)
    expect(() => Show({ valueOf: 1 })).toThrow("there is no field 'valueOf'")
  })

  test('also one that lets unknown fields through', () => {
    const Show = defineAction('show', handMade({
      type: 'object', properties: { row: { type: 'object', properties: { id: {} } } },
    }))
    expect(() => Show({ row: { id: 1, extra: 2 } })).toThrow(new TypeError("show: row has no field 'extra'"))
  })

  test.each([
    ['no schema', { row: 'string' }],
    ['no JSON Schema', { '~standard': { version: 1, vendor: 'v', validate: () => ({ value: 1 }) } }],
    ['no object', z.string()],
    ['a list', z.array(z.string())],
    ['a record, which names no field', z.record(z.string(), z.string())],
    ['something JSON cannot carry', z.object({ big: z.bigint() })],
    ['null', null],
  ])('and %s is refused where it is written', (_, schema) => {
    expect(() => defineAction('show', schema as never)).toThrow(/^defineAction\('show'\): the schema /)
    expect(() => defineEvent('set', schema as never)).toThrow(/^defineEvent\('set'\): the schema /)
  })
})

describe('a schema that answers later', () => {
  const unhandled = vi.fn()
  let logs: ReturnType<typeof captureLogs>
  beforeEach(() => {
    unhandled.mockClear()
    process.on('unhandledRejection', unhandled)
    logs = captureLogs()
  })
  afterEach(async () => {
    await settled()
    process.off('unhandledRejection', unhandled)
    logs.stop()
    expect(unhandled).not.toHaveBeenCalled()
  })
  const later = handMade({ type: 'object', properties: {} }, () => Promise.reject(new Error('late')))

  test('is refused by an action', () => {
    expect(() => defineAction('show', later)({})).toThrow(/asynchronously/)
  })

  test('is refused and logged by the events', () => {
    const events = new AppEvents(defineEvent('set', later))
    expect(events.parse({ type: RTVIType.UI_EVENT, data: { event: 'set' }, id: null })).toBeNull()
    expect(logs.lines[0]).toMatchObject({ level: 'ERROR', message: expect.stringMatching(/^app event 'set' is dropped: .*asynchronously/) })
  })
})

describe('a refused event is logged with its field and the reason, and at no level with a value', () => {
  const SECRET = '+00 00000 00001'
  const LONG = 'a whole number beyond 2^53, which JavaScript cannot hold exactly: send long ids as text'
  const NOT_FINITE = 'NaN or an infinity, which is not a number that can be used'
  const Row = { type: 'object', properties: { id: { type: 'integer' }, price: { type: 'number' } } }
  const json = {
    type: 'object',
    properties: {
      number: { type: 'integer' }, maybe: { anyOf: [{ type: 'integer' }, { type: 'null' }] }, price: { type: 'number' },
      either: { type: ['string', 'number'] }, free: {}, both: { allOf: [{ type: 'number' }, { type: 'integer' }] },
      limited: { allOf: [{ type: 'number' }, { minimum: 0 }] }, loose: { type: 'object' }, list: { type: 'array' }, yes: true,
      open: { type: 'object', additionalProperties: true }, row: { anyOf: [{ $ref: '#/$defs/Row' }, { type: 'string' }, { type: 'array' }] },
      some: { anyOf: [{ allOf: [{ type: 'number' }, { type: 'integer' }] }, { type: 'number' }] }, loop: { $ref: '#/$defs/Loop' }, name: { type: 'string', maxLength: 3 },
      rows: { type: 'array', items: { $ref: '#/$defs/Row' } }, by: { type: 'object', additionalProperties: { $ref: '#/$defs/Row' } },
      pair: { type: 'array', prefixItems: [{ type: 'string' }, { type: 'integer' }] },
    },
    $defs: { Row, Loop: { anyOf: [{ $ref: '#/$defs/Loop' }, { type: 'number' }] } },
  }
  /** A library that quotes the value in all that it says, and takes any number. */
  const quoting = (...path: (string | number | { key: string })[]) => handMade(json, (value) => ({
    issues: [{ message: `got ${JSON.stringify(value)}`, path, received: value }, { message: SECRET, path }],
  }))
  const zod = z.object({ number: z.int(), by: z.record(z.string(), z.object({ id: z.int() })).default({}) })
  class Quoting extends Error {
    override name = SECRET
  }

  /** The one line of a refusal above DEBUG. The value must be in no part of any line. */
  const refusal = (schema: Schema<never, never>, payload: unknown): { level: string; message: string } => {
    const logs = captureLogs()
    try {
      const events = new AppEvents(defineEvent('set', schema))
      expect(events.parse({ type: RTVIType.UI_EVENT, data: { event: 'set', payload }, id: null })).toBeNull()
    } finally {
      logs.stop()
    }
    for (const line of logs.lines) expect(line.message).not.toContain(SECRET)
    const above = logs.lines.filter((line) => line.level !== 'DEBUG')
    expect(above).toHaveLength(1)
    const [{ level, message, error }] = above as [(typeof above)[number]]
    expect(error).toBeUndefined()
    expect(message).not.toContain(SECRET)
    expect(message).not.toMatch(/9007199254740992|1152921504606846976/)
    return { level, message }
  }
  const any = (schema: unknown) => schema as Schema<never, never>

  test.each<[string, unknown, unknown, string]>([
    ['a wrong type', zod, { number: SECRET }, "'number' must be of type integer, and is string"],
    ['a field left out', zod, {}, "'number' is missing"],
    ['a key that the app chose', zod, { number: 1, by: { [SECRET]: { id: 'x' } } }, "'by.*.id' must be of type integer, and is string"],
    ['an unknown field', zod, { number: 1, extra: SECRET }, 'it has a field that the event does not have'],
    ['a fraction', zod, { number: 2.5 }, "'number' must be of type integer, and is number"],
    ['a long number, to a library that refuses it', zod, { number: 2 ** 60 }, `'number' is ${LONG}`],
    ['an infinity, to a library that refuses it', z.object({ price: z.number() }), { price: Infinity }, `'price' is ${NOT_FINITE}`],
    ['a message with the value', quoting('name'), { name: SECRET }, "'name' is not what the schema allows"],
    ['a path with the value', quoting('by', SECRET, 'id'), { by: { [SECRET]: { id: 1 } } }, "'by.*.id' is not what the schema allows"],
    ['a path made of the value', quoting(SECRET), { name: SECRET }, "'*' is missing"],
    ['a path of objects', quoting({ key: 'rows' }, { key: '0' }, { key: 'id' }), { rows: [{ id: SECRET }] }, "'rows.0.id' must be of type integer, and is string"],
    ['no path', quoting(), { name: SECRET }, 'the payload is not what the schema allows'],
  ])('%s', (_, schema, payload, reason) => {
    expect(refusal(any(schema), payload)).toEqual({ level: 'WARNING', message: `app event 'set' is dropped: ${reason}` })
  })

  test.each<[string, object, string]>([
    ['a whole number above 2^53', { number: 2 ** 60 }, `'number' is ${LONG}`],
    ['one below -2^53', { number: -(2 ** 60) }, `'number' is ${LONG}`],
    ['one that may be null', { maybe: 2 ** 53 }, `'maybe' is ${LONG}`],
    ['one that may be text', { either: 2 ** 53 }, `'either' is ${LONG}`],
    ['one where anything may be', { free: 2 ** 53 }, `'free' is ${LONG}`],
    ['one where the schema says no more than yes', { yes: 2 ** 53 }, `'yes' is ${LONG}`],
    ['one deep where anything may be', { free: [{ [SECRET]: [2 ** 53] }] }, `'free.0.*.0' is ${LONG}`],
    ['one in an object that declares nothing', { loose: { id: 2 ** 53 } }, `'loose.*' is ${LONG}`],
    ['one in a list that declares nothing', { list: [2 ** 53] }, `'list.0' is ${LONG}`],
    ['one in an object that takes more', { open: { id: 2 ** 53 } }, `'open.*' is ${LONG}`],
    ['one in a schema that refers to itself', { loop: 2 ** 53 }, `'loop' is ${LONG}`],
    ['one that may be a whole number', { some: 2 ** 53 }, `'some' is ${LONG}`],
    ['one that must be a number and whole', { both: 2 ** 53 }, `'both' is ${LONG}`],
    ['one in a field that the library passes on, though it is not declared', { rows: [{ [SECRET]: 2 ** 53 }] }, `'rows.0.*' is ${LONG}`],
    ['one in a list', { rows: [{ id: 1 }, { id: 2 ** 53 }] }, `'rows.1.id' is ${LONG}`],
    ['one in a tuple', { pair: ['a', 2 ** 53] }, `'pair.1' is ${LONG}`],
    ['one under a key that the app chose', { by: { [SECRET]: { id: 2 ** 53 } } }, `'by.*.id' is ${LONG}`],
    ['an infinity in place of a whole number', { number: Infinity }, `'number' is ${NOT_FINITE}: send long ids as text`],
    ['NaN in a field for decimals', { price: NaN }, `'price' is ${NOT_FINITE}`],
    ['an infinity in a field for decimals', { price: Infinity }, `'price' is ${NOT_FINITE}`],
    ['the other infinity, deep down', { rows: [{ price: -Infinity }] }, `'rows.0.price' is ${NOT_FINITE}`],
  ])('%s is refused by the SDK, also when the library takes it', (_, payload, reason) => {
    expect(refusal(any(handMade(json)), payload)).toEqual({ level: 'WARNING', message: `app event 'set' is dropped: ${reason}` })
  })

  test.each<[string, z.ZodType, unknown]>([
    ['unknown', z.unknown(), 2 ** 60],
    ['any', z.any(), 2 ** 60],
    ['JSON', z.json(), 2 ** 60],
    ['JSON, deep down', z.json(), [{ a: { b: [2 ** 60] } }]],
    ['text or a number', z.union([z.string(), z.number()]), 2 ** 60],
    ['a whole number or a decimal', z.union([z.int(), z.number()]), 2 ** 60],
    ['a record of anything', z.record(z.string(), z.unknown()), { x: 2 ** 60 }],
    ['a list of anything', z.array(z.unknown()), [2 ** 60]],
    ['the rest of a tuple', z.tuple([z.string()], z.unknown()), ['a', 2 ** 60]],
    ['an object that keeps what it does not have', z.looseObject({ a: z.string().optional() }), { b: 2 ** 60 }],
    ['the option of a union', z.union([z.object({ a: z.string() }), z.object({ a: z.unknown() })]), { a: 2 ** 60 }],
  ])('zod: a whole number above 2^53 is refused in %s', (_, schema, v) => {
    expect(refusal(any(z.object({ v: schema })), { v }).message).toMatch(/^app event 'set' is dropped: 'v[.*\da]*' is a whole number beyond 2\^53/)
  })

  test('a number is taken where it is right: 2^53 - 1, one for decimals only, and NaN where anything may be', () => {
    const events = new AppEvents(defineEvent('set', handMade(json)))
    const payload = {
      number: Number.MAX_SAFE_INTEGER, price: 1e300, limited: 2 ** 60, row: { price: 2 ** 60 }, free: [NaN, Infinity, 2 ** 53 - 1], either: 2.5, rows: [{ id: -0 }],
    }
    expect(events.parse({ type: RTVIType.UI_EVENT, data: { event: 'set', payload }, id: null })).toEqual({ event: 'set', payload })
  })

  test.each([{ loose: { id: 2 ** 53 } }, { list: [2 ** 53] }, { open: { id: 2 ** 53 } }])('a long number is refused before the library writes it as text: %j', (payload) => {
    const texts = handMade(json, (value) => ({ value: JSON.parse(JSON.stringify(value, (_, each) => (typeof each === 'number' ? String(each) : each) as unknown)) as unknown }))
    expect(refusal(any(texts), payload).message).toContain(LONG)
  })

  test('a long number in a field that the schema does not have is dropped with it, as in Python', () => {
    const events = new AppEvents(defineEvent('set', z.object({ by: z.object({ price: z.number().nullable() }) })))
    const payload = { by: { price: 2 ** 60, more: [2 ** 60] } }
    expect(events.parse({ type: RTVIType.UI_EVENT, data: { event: 'set', payload }, id: null }))
      .toEqual({ event: 'set', payload: { by: { price: 2 ** 60 } } })
  })

  test.each<[string, () => unknown, string]>([
    ["one of JavaScript's own errors", () => new TypeError(`cannot read ${SECRET}`), 'its schema threw TypeError'],
    ['an error with the value for a name', () => new Quoting(SECRET), 'its schema threw an error'],
    ['the value itself', () => SECRET, 'its schema threw an error'],
  ])('a schema that throws %s', (_, thrown, reason) => {
    const schema = any(handMade(json, () => { throw thrown() }))
    expect(refusal(schema, { name: SECRET })).toEqual({ level: 'ERROR', message: `app event 'set' is dropped: ${reason}` })
  })

  test('the names of unknown fields are the app\'s words, so they are at DEBUG, and no more than five', () => {
    const logs = captureLogs()
    const payload = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`f${i}`, SECRET]))
    expect(new AppEvents(defineEvent('set', zod)).parse({ type: RTVIType.UI_EVENT, data: { event: 'set', payload }, id: null })).toBeNull()
    logs.stop()
    expect(logs.lines.map(({ level, message }) => `${level} ${message}`)).toEqual([
      "WARNING app event 'set' is dropped: it has 8 fields that the event does not have",
      `DEBUG app event 'set' is dropped: ${[0, 1, 2, 3, 4].map((i) => `there is no field 'f${i}'`).join('; ')}; and 3 more`,
    ])
  })

  /** Problems that count how often somebody looks at where they are. */
  const many = (count: number, path: (i: number) => (string | number)[]) => {
    const looked = { times: 0 }
    const issues = Array.from({ length: count }, (_, i) => ({ message: `m${i}`, get path() { looked.times++; return path(i) } }))
    return { looked, schema: any(handMade(json, () => ({ issues }))) }
  }

  test('a message with very many problems costs the reasons of the first ones only', () => {
    const { looked, schema } = many(300_000, (i) => ['by', `k${i}`, 'id'])
    const { message } = refusal(schema, { name: 'x' })
    expect(message).toMatch(/^app event 'set' is dropped: 'by\.\*\.id' is missing; and 299950 more$/)
    expect(looked.times).toBe(50)
  })

  test('an action and a tool say ten problems, and look at no more', async () => {
    const { looked, schema } = many(300_000, (i) => [`f${i}`])
    const said = /f0: m0; .*f9: m9; and 299990 more$/
    expect(() => defineAction('show', schema)({ name: 'x' } as never)).toThrow(said)
    expect(looked.times).toBe(10)
    const it = tool({ name: 't', description: '', input: schema, run: () => 1 })
    await expect(it.call({ name: 'x' } as never, {} as never)).rejects.toThrow(said)
    expect(looked.times).toBe(20)
  })
})

test('names of events are data, too', () => {
  const logs = captureLogs()
  const events = new AppEvents(defineEvent('__proto__', z.object({})))
  const parse = (json: string) => events.parse({ type: RTVIType.UI_EVENT, data: JSON.parse(json) as unknown, id: null })
  expect(parse('{"event": "constructor"}')).toBeNull()
  expect(parse('{"event": "__proto__"}')).toEqual({ event: '__proto__', payload: {} })
  expect(parse('{"event": "__proto__", "payload": {"__proto__": {"a": 1}}}')).toBeNull()
  logs.stop()
})

test('only what defineEvent returned is an event', () => {
  expect(() => new AppEvents(defineAction('a', z.object({})) as never)).toThrow(TypeError)
})
