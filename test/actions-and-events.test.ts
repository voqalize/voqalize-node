/** Actions and app events beyond Python's tests: depth, unions, other libraries, and what is refused. */
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { AppEvents, defineAction, defineEvent, RTVIType, type Schema } from '../src/index.ts'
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
    expect(logs.lines[0]).toMatchObject({ level: 'ERROR', message: expect.stringMatching(/^'set' could not be checked: .*asynchronously/) })
  })
})

describe('what an event holds is logged at DEBUG only', () => {
  const SECRET = '+91 98765 43210'
  const events = new AppEvents(
    defineEvent('called', z.object({ number: z.int(), by: z.record(z.string(), z.int()).default({}) })),
    defineEvent('broken', handMade({ type: 'object', properties: { a: {} } }, (value) => {
      throw new TypeError(`cannot read ${JSON.stringify(value)}`)
    })),
  )
  const parse = (event: string, payload: unknown) => {
    const logs = captureLogs()
    try {
      expect(events.parse({ type: RTVIType.UI_EVENT, data: { event, payload }, id: null })).toBeNull()
      return logs.lines
    } finally {
      logs.stop()
    }
  }

  test.each([
    ['a wrong value', 'called', { number: SECRET }, "'called' did not fit its schema: see 'number'"],
    ['a key below the top', 'called', { number: 1, by: { [SECRET]: 'x' } }, "'called' did not fit its schema: see 'by'"],
    ['an unknown field', 'called', { number: 1, extra: SECRET }, "'called' did not fit its schema: see 'extra'"],
    ['a schema that throws', 'broken', { a: SECRET }, "'broken' could not be checked: its schema failed"],
  ])('%s', (_, event, payload, line) => {
    const lines = parse(event, payload)
    expect(lines.map((each) => each.level)).toEqual([event === 'broken' ? 'ERROR' : 'WARNING', 'DEBUG'])
    expect(lines[0]!.message).toBe(line)
    expect(lines[0]!.error).toBeUndefined()
    expect(lines[1]!.error).toBeDefined()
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
