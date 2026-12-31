/** What the model is told of a tool's input and result. */
import { expect, test } from 'vitest'
import { z } from 'zod'
import type { Schema } from '../../src/index.ts'
import { detailsOf } from '../../src/voice/internals.ts'
import { tool } from '../../src/voice/index.ts'

const make = <Input>(input: Schema<unknown, Input>) => tool({ name: 't', description: '', input, run: () => 1 })
/** A schema that writes itself as `root`, as any library might. */
const written = (root: Record<string, unknown>): Schema => ({
  '~standard': { version: 1, vendor: 'test', validate: (value) => ({ value }), jsonSchema: { input: () => root, output: () => root } },
})

test('references are written out, with what stands beside them, and the title at the top goes', () => {
  const Leaf = z.object({ x: z.string() }).meta({ id: 'Leaf', title: 'Leaf', description: 'A leaf.' })
  const made = make(z.object({ a: Leaf, b: z.array(Leaf.describe('Other.')) }).meta({ id: 'Root', title: 'Root', description: 'All.' }))
  const leaf = { type: 'object', properties: { x: { type: 'string' } }, required: ['x'], title: 'Leaf', description: 'A leaf.' }
  expect(made.parameters).toEqual({
    type: 'object', description: 'All.', required: ['a', 'b'],
    properties: { a: leaf, b: { type: 'array', items: { ...leaf, description: 'Other.' } } },
  })
  expect(detailsOf(made)).toEqual({ title: 'Root', hasInput: true, containsItself: false })
})

test('a schema that contains itself is accepted, and only that part keeps its references', () => {
  interface Node { v: string; kids: Node[] }
  const Node: z.ZodType<Node> = z.object({ v: z.string(), get kids() { return z.array(Node) } })
  const node = (self: string) => ({
    type: 'object', required: ['v', 'kids'],
    properties: { v: { type: 'string' }, kids: { type: 'array', items: { $ref: `#/$defs/${self}` } } },
  })
  const top = make(Node)
  expect(top.parameters).toEqual({ ...node('Self'), $defs: { Self: node('Self') } })
  expect(detailsOf(top).containsItself).toBe(true)

  const Leaf = z.object({ x: z.string() }).meta({ id: 'Leaf' })
  const inside = make(z.object({ leaf: Leaf, tree: Node, again: Node })).parameters as { properties: Record<string, object>; $defs: object }
  expect(inside.properties['leaf']).toEqual({ type: 'object', properties: { x: { type: 'string' } }, required: ['x'] })
  const [name] = Object.keys(inside.$defs) as [string]
  expect(inside.$defs).toEqual({ [name]: node(name) })
  expect(inside.properties['tree']).toEqual({ $ref: `#/$defs/${name}` })

  expect(detailsOf(make(z.object({ any: z.json() }))).containsItself).toBe(true)
})

test('two parts that contain each other, a strange name and a definition nobody uses', () => {
  const A = { type: 'object', properties: { b: { $ref: '#/$defs/b~1c' } } }
  const B = { anyOf: [{ $ref: '#/$defs/A' }, { $ref: '#/$defs/Leaf' }] }
  const { parameters } = make(written({ type: 'object', properties: { a: { $ref: '#/$defs/A' } }, $defs: { A, 'b/c': B, Leaf: { type: 'null' }, Unused: { $ref: '#/$defs/Unused' } } }))
  expect(parameters).toEqual({
    type: 'object', properties: { a: { $ref: '#/$defs/A' } },
    $defs: { A: { type: 'object', properties: { b: { $ref: '#/$defs/b~1c' } } }, 'b/c': { anyOf: [{ $ref: '#/$defs/A' }, { type: 'null' }] } },
  })
})

test('a field may be called like a keyword, and a default may look like one', () => {
  const properties = { $ref: { type: 'string' }, $defs: { type: 'string' }, title: { type: 'string' }, properties: { default: { $ref: '#/$defs/X' } } }
  const { parameters } = make(written({ type: 'object', properties, $defs: { X: { type: 'null' } } }))
  expect(parameters).toEqual({ type: 'object', properties })
})

test('there are always properties and a type, and a tool without input has the empty object of Python', () => {
  expect(make(z.object({})).parameters).toEqual({ type: 'object', properties: {} })
  const both = make(written({ allOf: [{ type: 'object', properties: { a: {} } }] }))
  expect(both.parameters).toMatchObject({ type: 'object', properties: {}, allOf: [{}] })
  const none = tool({ name: 't', description: '', run: () => 1 })
  expect(none.parameters).toEqual({ type: 'object', properties: {}, additionalProperties: false })
  expect(detailsOf(none)).toEqual({ title: null, hasInput: false, containsItself: false })
})

test('it is the input side: a field with a default may be left out, in the result too', () => {
  const Shape = z.object({ n: z.string().default('x') })
  const made = tool({ name: 't', description: '', input: Shape, output: Shape, run: () => ({}) })
  expect(made.parameters['required']).toBeUndefined()
  expect(made.returns).toEqual({ type: 'object', properties: { n: { type: 'string', default: 'x' } } })
  expect(tool({ name: 't', description: '', output: z.array(z.string()), run: () => [] }).returns).toEqual({ type: 'array', items: { type: 'string' } })
  expect(tool({ name: 't', description: '', run: () => [] }).returns).toBeNull()
})

test('two references with one last name keep apart', () => {
  const list = (ref: string) => ({ type: 'array', items: { $ref: ref } })
  const { parameters } = make(written({
    type: 'object', properties: { a: { $ref: '#/$defs/T' }, b: { $ref: '#/definitions/T' } }, $defs: { T: list('#/$defs/T') }, definitions: { T: list('#/definitions/T') },
  }))
  expect(parameters['$defs']).toEqual({ T: list('#/$defs/T'), T_: list('#/$defs/T_') })
  expect(parameters['properties']).toEqual({ a: { $ref: '#/$defs/T' }, b: { $ref: '#/$defs/T_' } })
})

test('arguments that are nested too deep are refused in words', async () => {
  let deep: unknown = 'x'
  for (let i = 0; i < 100_000; i++) deep = [deep]
  const made = make(z.object({ any: z.json() }))
  await expect(made.call({ any: deep }, { signal: new AbortController().signal })).rejects.toThrow(/^invalid arguments: /)
})
