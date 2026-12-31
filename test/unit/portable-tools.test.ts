/**
 * Port of `unit/test_portable_tools.py`: a tool, its schema and its call. `a_sync_tool_is_refused` cannot exist:
 * `run` may return a value or a promise, and JavaScript cannot tell an `async` function from another. Python
 * reads "2" as the number 2; in Node the schema is followed strictly, as for app events.
 */
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { captureLogs } from '../support/session.ts'
import { tool, type Tool, type ToolOptions } from '../../src/voice/index.ts'

const turn = { signal: new AbortController().signal }

test('the input is declared flat with its references written out', async () => {
  const Where = z.object({ city: z.string(), nights: z.int().default(1) }).meta({ id: 'PortableWhere', description: 'Where to go.' })
  const Trip = z.object({ where: Where, kind: z.enum(['work', 'leisure']) }).describe('A trip.')
  const seen: z.output<typeof Trip>[] = []
  const book = tool({ name: 'book', description: 'Book a trip.', input: Trip, run: async (trip) => (seen.push(trip), 'booked') })
  expect([book.type, book.name, book.description, book.needsResultNow, book.param]).toEqual(['tool', 'book', 'Book a trip.', false, 'args'])
  const { properties } = book.parameters as { properties: Record<string, { properties: Record<string, { type: string }> }> }
  expect(Object.keys(properties)).toEqual(['where', 'kind'])
  expect(book.parameters).not.toHaveProperty('$defs')
  expect(properties['where']!.properties['city']!.type).toBe('string')
  expect(await book.call({ where: { city: 'Pune' }, kind: 'work' }, turn)).toBe('booked')
  expect(seen).toEqual([{ where: { city: 'Pune', nights: 1 }, kind: 'work' }])
})

test('arguments are checked before the call', async () => {
  const input = z.object({ level: z.int(), tone: z.enum(['soft', 'firm']).default('soft') })
  let ran = 0
  const nudge = tool({ name: 'nudge', description: 'Nudge.', input, run: ({ level, tone }) => (ran++, `${level}:${tone}`) })
  expect(nudge.parameters['required']).toEqual(['level'])
  expect(await nudge.call({ level: 2, extra: 1 }, turn)).toBe('2:soft')
  await expect(nudge.call({ level: 1, tone: 'loud' }, turn)).rejects.toThrow('tone')
  await expect(nudge.call({ level: '2' }, turn)).rejects.toThrow('level')
  expect(ran).toBe(1)
})

test('without input it takes an empty object, whatever the model sends', async () => {
  const seen: unknown[] = []
  const ping = tool({ name: 'ping', description: 'Ping.', run: (input, given) => (seen.push(input, given), 'pong') })
  expect(ping.parameters).toEqual({ type: 'object', properties: {}, additionalProperties: false })
  expect(await ping.call({ made: 'up' }, turn)).toBe('pong')
  expect(seen).toEqual([{}, turn])
})

describe('what the model reads when its arguments do not fit', () => {
  const Rows = z.object({ kind: z.enum(['a', 'b']), rows: z.array(z.object({ id: z.int() })) })
  const rows = tool({ name: 'rows', description: '', input: Rows, run: () => 1 })
  const reason = (made: Tool, args: unknown): Promise<string> =>
    made.call(args as never, turn).then(() => 'it ran', (error: Error) => error.message)

  test('is one line that names each field', async () => {
    expect(await reason(rows, { kind: 'c', rows: [{ id: 1 }, { id: 1.5 }] })).toBe(
      'invalid arguments: kind: Invalid option: expected one of "a"|"b"; rows.1.id: Invalid input: expected int, received number',
    )
    expect(await reason(rows, [])).toBe('invalid arguments: Invalid input: expected object, received array')
    const lines = tool({ name: 'l', description: '', input: z.object({ a: z.string('two\r\nlines') }), run: () => 1 })
    expect(await reason(lines, {})).toBe('invalid arguments: a: two lines')
  })

  test('is not longer than ten reasons', async () => {
    const { lines, stop } = captureLogs()
    expect(await reason(rows, { kind: 'a', rows: Array(10).fill({}) })).not.toContain('more')
    stop()
    // The model can mend it: no news for the developer here.
    expect(lines).toEqual([])
    const said = await reason(rows, { kind: 'a', rows: Array(200).fill({}) })
    expect(said).toMatch(/rows\.9\.id: [^;]*; and 190 more$/)
  })
})

test('a schema that checks asynchronously is refused at the call, and the developer is told', async () => {
  const input = z.object({ a: z.string().refine(async () => true) })
  const { lines, stop } = captureLogs()
  await expect(tool({ name: 'late', description: '', input, run: () => 1 }).call({ a: 'x' }, turn)).rejects.toThrow('asynchronously')
  stop()
  expect(lines.map(({ level, message }) => `${level} ${message}`)).toEqual([expect.stringMatching(/^ERROR tool late cannot be called: /)])
})

test('a call that nobody waits for does not end the process', async () => {
  void tool({ name: 'x', description: '', run: () => Promise.reject(new Error('unseen')) }).call({}, turn)
  await new Promise(setImmediate)
})

test.each<[string, Partial<Record<keyof ToolOptions, unknown>>]>([
  ['name must be a string', { name: undefined }],
  ['no model takes this name', { name: '' }],
  ['no model takes this name', { name: 'two words' }],
  ['no model takes this name', { name: 'café' }],
  ['no model takes this name', { name: 'x'.repeat(129) }],
  ['description must be a string', { description: undefined }],
  ['run must be a function', { run: undefined }],
  ['param must be a name', { param: '' }],
  ['object with named fields', { input: z.string() }],
  ['object with named fields', { input: z.record(z.string(), z.string()) }],
  ['must offer both', { input: { type: 'object' } }],
  ['cannot be written as JSON Schema', { input: z.object({ a: z.bigint() }) }],
  ['output must be a schema', { output: {} }],
  ['output cannot be written', { output: z.bigint() }],
])('C5: tool() refuses what can never work: %s', (reason, wrong) => {
  const options = { name: 'good', description: '', run: () => 1, ...wrong }
  expect(() => tool(options as ToolOptions)).toThrow(new RegExp(`^tool\\(.*${reason}`))
})

test.each([null, 'request'])('param %s is kept', (param) => {
  expect(tool({ name: 'x', description: '', param, needsResultNow: true, run: () => 1 })).toMatchObject({ param, needsResultNow: true })
})
