/** The limit on nesting, in the two places that walk through declared fields, and the counting itself. */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { z } from 'zod'
import { AppEvents, defineAction, defineEvent, RTVIType, type Schema } from '../../src/index.ts'
import { isTextTooDeep, levelsOf, run, type Steps } from '../../src/internal/depth.ts'
import { MalformedFrameError, RTVIFrame, WireSerializer } from '../../src/wire/index.ts'
import { flat } from '../support/flat.ts'
import { captureLogs } from '../support/session.ts'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => void (logs = captureLogs()))
afterEach(() => logs.stop())

const LIMIT = 'is nested too deeply: at most 2,000 levels are allowed'
function nested(levels: number, inside: unknown = 'secret'): unknown {
  let value = inside
  for (let i = 0; i < levels; i++) value = i % 2 ? [value] : { next: value }
  return value
}
/** A schema of an object with a title and a tree, whose check is `validate`. */
const schemaWith = (validate: (value: unknown) => unknown): Schema => {
  const fields = z.object({ title: z.string(), tree: z.unknown() })
  return { '~standard': { ...fields['~standard'], validate } } as never
}
const usesUpTheStack = schemaWith(() => {
  throw new RangeError('Maximum call stack size exceeded')
})
const event = (tree: unknown) => ({ type: RTVIType.UI_EVENT, data: { event: 'moved', payload: { title: 't', tree } }, id: null })

describe('an action', () => {
  test('takes what makes a message of 2,000 levels, and no more', () => {
    const Show = defineAction('show', z.object({ title: z.string(), tree: z.unknown() }))
    const { command, payload } = Show({ title: 't', tree: nested(1_998) })
    expect(flat(payload['tree'])).toEqual(flat(nested(1_998)))
    // So whatever an action takes can be sent.
    expect(() => new WireSerializer().serialize(new RTVIFrame({ data: { command, payload } }))).not.toThrow()
    for (const levels of [1_999, 50_000]) {
      expect(() => Show({ title: 't', tree: nested(levels) })).toThrow(new MalformedFrameError(`show: 'tree' ${LIMIT}`))
    }
  })
  test('counts before the schema can drop a level, and after it added one', () => {
    const Less = defineAction('less', schemaWith(() => ({ value: { title: 't', tree: 1 } })))
    expect(() => Less({ title: 't', tree: nested(1_999) })).toThrow(new MalformedFrameError(`less: 'tree' ${LIMIT}`))
    const More = defineAction('more', schemaWith((value) => ({ value: { title: 't', tree: [(value as { tree: unknown }).tree] } })))
    expect(flat(More({ title: 't', tree: nested(1_997) }).payload['tree'])).toEqual(flat([nested(1_997)]))
    expect(() => More({ title: 't', tree: nested(1_998) })).toThrow(new MalformedFrameError(`more: 'tree' ${LIMIT}`))
  })
  test('is refused by name when the schema uses up the stack below the limit', () => {
    const Show = defineAction('show', usesUpTheStack)
    expect(() => Show({ title: 't', tree: nested(9) })).toThrow(new MalformedFrameError("show: the stack ran out on 'tree', which has 9 levels"))
  })
  test('with a schema that names itself is taken or refused by name, however much stack there is', () => {
    const Show = defineAction('show', z.object({ title: z.string(), tree: z.json() }))
    expect(flat(Show({ title: 't', tree: nested(50) as never }).payload['tree'])).toEqual(flat(nested(50)))
    expect(() => Show({ title: 't', tree: nested(50_000) as never })).toThrow(new MalformedFrameError(`show: 'tree' ${LIMIT}`))
  })
})

describe('an app event', () => {
  test('is taken in a message of 2,000 levels, and dropped with one more', () => {
    const events = new AppEvents(defineEvent('moved', z.object({ title: z.string(), tree: z.unknown() })))
    expect(flat(events.parse(event(nested(1_998))))).toEqual(flat({ event: 'moved', payload: { title: 't', tree: nested(1_998) } }))
    expect(logs.lines).toEqual([])
    for (const levels of [1_999, 50_000]) expect(events.parse(event(nested(levels)))).toBeNull()
    const line = { level: 'ERROR', message: `app event 'moved' is dropped: 'tree' ${LIMIT}`, error: undefined }
    expect(logs.lines).toMatchObject([line, line])
  })
  test('is dropped by name when the schema uses up the stack below the limit', () => {
    expect(new AppEvents(defineEvent('moved', usesUpTheStack)).parse(event(nested(9)))).toBeNull()
    expect(logs.lines).toMatchObject([{ level: 'ERROR', message: "app event 'moved' is dropped: the stack ran out on 'tree', which has 9 levels", error: undefined }])
  })
  test('and without its name when the schema does not have it: the app chose it', () => {
    const open = { type: 'object', properties: { title: {} }, additionalProperties: true }
    const Open = defineEvent('moved', {
      '~standard': { ...usesUpTheStack['~standard'], jsonSchema: { input: () => open, output: () => open } },
    } as typeof usesUpTheStack)
    expect(new AppEvents(Open).parse(event(nested(9)))).toBeNull()
    expect(logs.lines.map(({ level, message }) => `${level} ${message}`)).toEqual([
      "ERROR app event 'moved' is dropped: the stack ran out on a field that the event does not have, which has 9 levels",
    ])
  })
  test('an asynchronous answer is a used-up stack only when the fields are deep, as zod answers one so', () => {
    const later = new AppEvents(defineEvent('moved', schemaWith(async () => ({ value: {} }))))
    expect(later.parse(event(nested(600)))).toBeNull()
    expect(later.parse(event(nested(400)))).toBeNull()
    expect(logs.lines.map((line) => line.message)).toEqual([
      "app event 'moved' is dropped: the stack ran out on 'tree', which has 600 levels",
      expect.stringMatching(/asynchronously/),
    ])
  })
})

test('the deepest field is named, wherever it stands', () => {
  const Show = defineAction('show', usesUpTheStack)
  expect(() => Show({ tree: nested(9), title: 't' })).toThrow("the stack ran out on 'tree', which has 9 levels")
})

test('other errors stay what they are', () => {
  for (const error of [new RangeError('out of range'), new Error('Maximum call stack size exceeded')]) {
    const Show = defineAction('show', schemaWith(() => {
      throw error
    }))
    expect(() => Show({ title: 't', tree: nested(9) })).toThrow(error)
  }
  const Slow = defineAction('slow', z.object({ a: z.string().refine(async () => true) }))
  expect(() => Slow({ a: 'x' })).toThrow(/asynchronously/)
})

describe('counting', () => {
  test.each<[number, unknown]>([
    [0, 1], [0, null], [0, undefined], [1, []], [1, {}], [2, [[], [], {}]], [3, { a: 1, b: { c: [] }, d: [] }],
    [2_000, nested(2_000)], [Infinity, nested(2_001)], [Infinity, nested(100_000)], [1, [new Date(0)].slice(1)],
  ])('%d levels', (levels, value) => {
    expect(levelsOf(value)).toBe(levels)
  })
  test('the same object in two places counts for the deeper one', () => {
    const same = nested(3)
    expect(levelsOf([same, [[same]]])).toBe(6)
    expect(levelsOf([[[same]], same])).toBe(6)
    // Below the limit where it stands first, and above it where it stands again.
    const long = nested(1_500)
    expect(levelsOf([long, nested(600, long)])).toBe(Infinity)
  })
  test('many ways to the same object take no more time than one', () => {
    let value: unknown = 1
    for (let i = 0; i < 100; i++) value = [value, value]
    expect(levelsOf(value)).toBe(100)
  })
  test('a value that holds itself ends', () => {
    const ring: Record<string, unknown> = {}
    ring['self'] = [ring]
    expect(levelsOf(ring)).toBe(2)
  })
  test('a value that makes more of itself as it is read ends at the limit', () => {
    const endless = (): object => ({ get next() { return endless() } })
    expect(levelsOf(endless())).toBe(Infinity)
  })
  test('the shortest text that is too deep, and the longest that is not looked at', () => {
    expect(isTextTooDeep('['.repeat(2_001) + ']'.repeat(2_001))).toBe(true)
    expect(isTextTooDeep('['.repeat(2_000) + ']'.repeat(2_000))).toBe(false)
  })
  test('the end of a text inside a string is an end', () => {
    for (const end of ['"', '"\\', '"\\"']) expect(isTextTooDeep('[]'.repeat(3_000) + end)).toBe(false)
  })
})

test('run gives results and errors to the step that asked for them', () => {
  function* down(level: number): Steps<number> {
    if (level === 0) throw new Error('bottom')
    try {
      return ((yield down(level - 1)) as number) + 1
    } catch (error) {
      if (level < 10) throw error
      return ((yield (function* (): Steps<number> { return 5 })()) as number) + level
    }
  }
  expect(run(down(12))).toBe(17)
  expect(() => run(down(9))).toThrow('bottom')
})
