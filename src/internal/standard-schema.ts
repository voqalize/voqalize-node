/**
 * What the SDK does with a customer's schema, through Standard Schema and Standard JSON Schema only:
 * it checks a value, and it reads from the JSON Schema which fields there are.
 */
import { outOfStack } from './depth.ts'
import type { Schema } from '../schema.ts'
import { pyRepr } from './py-repr.ts'

/** One node of a JSON Schema, 2020-12. */
export type JsonSchema = { readonly [keyword: string]: unknown }

export const isNode = (value: unknown): value is JsonSchema => typeof value === 'object' && value !== null && !Array.isArray(value)

export const list = (value: unknown): readonly JsonSchema[] => (Array.isArray(value) ? value.filter(isNode) : [])

const own = (value: object, key: string): unknown =>
  Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined

/**
 * The JSON Schema of an object with named fields. Throws a `TypeError` that begins with `what` when
 * there is none: the library has no JSON Schema, or the schema is no object.
 */
export function objectSchema(what: string, schema: Schema, side: 'input' | 'output'): JsonSchema {
  const standard = (schema as Partial<Schema> | null | undefined)?.['~standard']
  if (typeof standard?.validate !== 'function' || typeof standard.jsonSchema?.[side] !== 'function') {
    throw new TypeError(`${what}: the schema must offer both Standard Schema and Standard JSON Schema, as zod 4 does`)
  }
  let root: JsonSchema
  try {
    root = standard.jsonSchema[side]({ target: 'draft-2020-12' })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new TypeError(`${what}: the schema cannot be written as JSON Schema: ${reason}`, { cause: error })
  }
  const { type, fields, rest } = shapeOf(root, root)
  if (type !== 'object' || (fields.size === 0 && isNode(rest))) {
    throw new TypeError(`${what}: the schema must be an object with named fields`)
  }
  return root
}

export class AsyncSchemaError extends TypeError {}

/** Checks a value. A schema that answers with a promise is refused: nothing here can wait for it. */
export function validateNow<Output>(schema: Schema<unknown, Output>, value: unknown) {
  const result = schema['~standard'].validate(value)
  if (typeof (result as Partial<PromiseLike<unknown>>).then === 'function') {
    ;(result as Promise<unknown>).catch(() => {})
    throw new AsyncSchemaError('the schema checks its values asynchronously; only a schema that answers at once can be used')
  }
  return result as Exclude<typeof result, Promise<unknown>>
}

/**
 * The name of the field that is nested too deeply, when that is what an error of a schema comes from,
 * else null. zod answers a used-up stack by trying again asynchronously, so there it looks like a
 * schema that is asynchronous.
 */
export function tooDeepField(error: unknown, fields: unknown): string | null {
  const used = outOfStack(error)
  if (!used && !(error instanceof AsyncSchemaError)) return null
  const [name, levels] = deepest(fields)
  return used || levels > 500 ? name : null
}

/** The field that goes down the furthest, and how far. It takes no stack, and a value that holds itself ends. */
function deepest(value: unknown): readonly [string, number] {
  let found: readonly [string, number] = ['', 0]
  for (const [name, field] of Object.entries(value ?? {})) {
    const seen = new Set<unknown>()
    let levels = 0
    for (let level: unknown[] = [field]; level.length > 0; levels++) {
      level = level.flatMap((each) => {
        if (typeof each !== 'object' || each === null || seen.has(each)) return []
        seen.add(each)
        return Object.values(each) as unknown[]
      })
    }
    if (levels > found[1]) found = [name, levels]
  }
  return found
}

/** Where in the value an issue is, such as `rows.0.id`. */
export function pathOf(issue: { readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined }): string {
  return (issue.path ?? []).map((part) => String(typeof part === 'object' ? part.key : part)).join('.')
}

/** The node that `$ref` points to. A pointer that leads nowhere says nothing about the value. */
export function resolve(node: JsonSchema, root: JsonSchema): JsonSchema {
  const ref = node['$ref']
  if (typeof ref !== 'string') return node
  if (ref === '#') return root
  let at: unknown = root
  for (const part of ref.replace(/^#\//, '').split('/')) {
    at = isNode(at) ? own(at, decodeURIComponent(part).replaceAll('~1', '/').replaceAll('~0', '~')) : undefined
  }
  return isNode(at) ? at : {}
}

export interface Shape {
  readonly type: unknown
  /** The declared fields, in the schema's order. */
  readonly fields: ReadonlyMap<string, JsonSchema>
  /** What other fields may hold; null when there may be none. */
  readonly rest: JsonSchema | null
  /** The names of the fields that must be there. */
  readonly required: ReadonlySet<string>
}

/** What a node says about an object, its `$ref` and `allOf` included. */
export function shapeOf(node: JsonSchema, root: JsonSchema): Shape {
  let type = node['type']
  const fields = new Map<string, JsonSchema>()
  const target = resolve(node, root)
  const parts = [...(target === node ? [] : [target]), ...list(node['allOf'])].map((part) => shapeOf(part, root))
  for (const part of parts) {
    type ??= part.type
    for (const [name, field] of part.fields) fields.set(name, field)
  }
  const properties = node['properties']
  if (isNode(properties)) {
    type ??= 'object'
    for (const [name, field] of Object.entries(properties)) fields.set(name, isNode(field) ? field : {})
  }
  const required = new Set(parts.flatMap((part) => [...part.required]))
  if (Array.isArray(node['required'])) for (const name of node['required']) required.add(String(name))
  let rest: JsonSchema | null = null
  const more = node['additionalProperties'] ?? node['unevaluatedProperties']
  if (isNode(more)) rest = more
  else if (more === true || isNode(node['patternProperties'])) rest = {}
  else rest = parts.find((part) => part.rest !== null)?.rest ?? null
  // An object that names no field at all, and does not say that it is empty, may hold anything.
  if (type !== 'object' || (fields.size === 0 && more === undefined && !isNode(properties))) rest ??= {}
  return { type, fields, rest, required }
}

/** The names in `value` that the schema's top level does not have. */
export function unknownFields(value: object, root: JsonSchema): string[] {
  const { fields, rest } = shapeOf(root, root)
  if (rest !== null) return []
  return Object.keys(value).filter((name) => !fields.has(name) && (value as Record<string, unknown>)[name] !== undefined)
}

const typeName = (value: unknown): string =>
  value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value

/** Whether a value can be the one that this node describes: how an option of a union is found. */
function fits(value: unknown, node: JsonSchema, root: JsonSchema): boolean {
  const target = resolve(node, root)
  if (target !== node && !fits(value, target, root)) return false
  if ('const' in node && node['const'] !== value) return false
  if (Array.isArray(node['enum']) && !node['enum'].includes(value)) return false
  const options = list(node['anyOf'] ?? node['oneOf'])
  if (options.length > 0 && !options.some((option) => fits(value, option, root))) return false
  if (!list(node['allOf']).every((part) => fits(value, part, root))) return false
  const type = node['type']
  const actual = typeName(value)
  if (type !== undefined) {
    const types: unknown[] = Array.isArray(type) ? type : [type]
    if (!types.includes(actual) && !(types.includes('integer') && Number.isInteger(value))) return false
  }
  if (actual === 'array') {
    return (value as unknown[]).every((item, i) => fits(plain(item), itemOf(node, i), root))
  }
  if (actual !== 'object') return true
  const names = Array.isArray(node['required']) ? (node['required'] as string[]) : []
  if (names.some((name) => own(value as object, name) === undefined)) return false
  const { fields, rest } = shapeOf(node, root)
  return Object.entries(value as object).every(([name, item]) => {
    if (item === undefined) return true
    const field = fields.get(name) ?? rest
    return field !== null && fits(plain(item), field, root)
  })
}

function itemOf(node: JsonSchema, index: number): JsonSchema {
  const item = list(node['prefixItems'])[index] ?? node['items']
  return isNode(item) ? item : {}
}

/** A value as `JSON.stringify` would see it: a `Date` is its text. */
function plain(value: unknown): unknown {
  const toJson = (value as { toJSON?: unknown } | null | undefined)?.toJSON
  return typeof toJson === 'function' && typeof value === 'object' ? (value as { toJSON: () => unknown }).toJSON() : value
}

/** The node that says the most about this value: its `$ref` followed, the right option of a union taken. */
function nodeFor(value: unknown, node: JsonSchema, root: JsonSchema): JsonSchema {
  const target = resolve(node, root)
  if (target !== node) return nodeFor(value, target, root)
  const options = list(node['anyOf'] ?? node['oneOf'])
  if (options.length === 0) return node
  const option = options.find((each) => fits(value, each, root))
  return option === undefined ? {} : nodeFor(value, option, root)
}

/**
 * The value as the app receives it: plain JSON, with every declared field at every depth, null for
 * one that was left out, in the schema's order. So the app may read a field without asking whether
 * it is there. Throws a `TypeError` for a field that the schema does not have, and for what JSON
 * cannot carry.
 */
export function complete(value: unknown, node: JsonSchema, root: JsonSchema): unknown {
  return fill(value, node, root, [], new Set())
}

function fill(raw: unknown, node: JsonSchema, root: JsonSchema, path: readonly string[], within: Set<object>): unknown {
  const where = (): string => (path.length === 0 ? 'the value' : path.join('.'))
  const value = plain(raw)
  if (value === null || value === undefined) return null
  if (typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return value
    throw new TypeError(`${where()} is ${value}, which JSON cannot carry`)
  }
  if (typeof value !== 'object') throw new TypeError(`${where()} is a ${typeof value}, which JSON cannot carry`)
  if (within.has(value)) throw new TypeError(`${where()} contains itself`)
  within.add(value)
  try {
    const described = nodeFor(value, node, root)
    if (Array.isArray(value)) {
      return Array.from(value as unknown[], (item, i) => fill(item, itemOf(described, i), root, [...path, String(i)], within))
    }
    // A Map, a Set, a Promise or bytes would arrive as {} or as nonsense.
    const kind = Object.prototype.toString.call(value).slice(8, -1)
    if (kind !== 'Object') throw new TypeError(`${where()} is a ${kind}, which JSON cannot carry`)
    const { fields, rest } = shapeOf(described, root)
    const out: [string, unknown][] = []
    for (const [name, field] of fields) out.push([name, fill(own(value, name), field, root, [...path, name], within)])
    for (const [name, item] of Object.entries(value)) {
      if (fields.has(name) || item === undefined) continue
      if (rest === null) throw new TypeError(`${where()} has no field ${pyRepr(name)}`)
      out.push([name, fill(item, rest, root, [...path, name], within)])
    }
    // Not by assignment: a field may be called __proto__.
    return Object.fromEntries(out)
  } finally {
    within.delete(value)
  }
}
