/**
 * What the SDK does with a customer's schema, through Standard Schema and Standard JSON Schema only:
 * it checks a value, and it reads from the JSON Schema which fields there are.
 */
import { deepestField, MAX_LEVELS, outOfStack, run, type Steps, tooDeep, TooDeepError } from './depth.ts'
import type { Schema } from '../schema.ts'
import { pathTo, type Place } from './place.ts'
import { pyRepr } from './py-repr.ts'
import { errorMessage, isA } from './safe-text.ts'

/** One node of a JSON Schema, 2020-12. */
export type JsonSchema = { readonly [keyword: string]: unknown }

export const isNode = (value: unknown): value is JsonSchema => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The node that says nothing. */
export const ANYTHING: JsonSchema = {}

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
    throw new TypeError(`${what}: the schema cannot be written as JSON Schema: ${errorMessage(error)}`, { cause: error })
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
 * Why fields were refused, when it was for their depth, else null. The limit comes first. Below it a
 * schema that names itself can still use up the stack, because its library calls itself. zod answers
 * that by trying again asynchronously, so there it looks like a schema that is asynchronous.
 */
export function depthReason(error: unknown, fields: unknown, shown: (name: string) => string = pyRepr): string | null {
  if (isA(error, TooDeepError)) return error.message
  const used = outOfStack(error)
  if (!used && !isA(error, AsyncSchemaError)) return null
  const [name, levels] = deepestField(fields)
  return used || levels > 500 ? `the stack ran out on ${shown(name)}, which has ${levels} levels` : null
}

/** How many problems one message names. */
const NAMED = 10

/** The first problems of a value that a schema refused, and how many more there are. A page or a model can cause any number. */
export function problems(issues: ReadonlyArray<{ readonly message: string } & Parameters<typeof pathOf>[0]>): string {
  const first = issues.slice(0, NAMED).map((issue) => [pathOf(issue), issue.message].filter((part) => part !== '').join(': '))
  return first.join('; ') + (issues.length > NAMED ? `; and ${issues.length - NAMED} more` : '')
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
  return isNode(at) ? at : ANYTHING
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
    for (const [name, field] of Object.entries(properties)) fields.set(name, isNode(field) ? field : ANYTHING)
  }
  const required = new Set(parts.flatMap((part) => [...part.required]))
  if (Array.isArray(node['required'])) for (const name of node['required']) required.add(String(name))
  let rest: JsonSchema | null = null
  const more = node['additionalProperties'] ?? node['unevaluatedProperties']
  if (isNode(more)) rest = more
  else if (more === true || isNode(node['patternProperties'])) rest = ANYTHING
  else rest = parts.find((part) => part.rest !== null)?.rest ?? null
  // An object that names no field at all, and does not say that it is empty, may hold anything.
  if (type !== 'object' || (fields.size === 0 && more === undefined && !isNode(properties))) rest ??= ANYTHING
  return { type, fields, rest, required }
}

/** The names in `value` that the schema's top level does not have. */
export function unknownFields(value: object, root: JsonSchema): string[] {
  const { fields, rest } = shapeOf(root, root)
  if (rest !== null) return []
  return Object.keys(value).filter((name) => !fields.has(name) && (value as Record<string, unknown>)[name] !== undefined)
}

/** Whether the schema has a field of this name. */
export const isDeclared = (name: string, root: JsonSchema): boolean => shapeOf(root, root).fields.has(name)

const typeName = (value: unknown): string =>
  value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value

/**
 * What `fits` found for each array and object. Without it a schema that holds itself is gone through again at every
 * level, and twice as often at each for two options that are alike: 2,000 levels would never end.
 */
type Found = Map<JsonSchema, Map<object, boolean>>

/** Whether a value can be the one that this node describes: how an option of a union is found. */
function* fits(value: unknown, node: JsonSchema, root: JsonSchema, found: Found): Steps<boolean> {
  if (node === ANYTHING) return true
  if (typeof value !== 'object' || value === null) return (yield fitsHere(value, node, root, found)) as boolean
  let known = found.get(node)
  if (known === undefined) found.set(node, (known = new Map()))
  const before = known.get(value)
  if (before !== undefined) return before
  // For a value that holds itself, which `fill` refuses.
  known.set(value, true)
  const answer = (yield fitsHere(value, node, root, found)) as boolean
  known.set(value, answer)
  return answer
}

function* fitsHere(value: unknown, node: JsonSchema, root: JsonSchema, found: Found): Steps<boolean> {
  const target = resolve(node, root)
  if (target !== node && !(yield fits(value, target, root, found))) return false
  if ('const' in node && node['const'] !== value) return false
  if (Array.isArray(node['enum']) && !node['enum'].includes(value)) return false
  const options = list(node['anyOf'] ?? node['oneOf'])
  if (options.length > 0 && (yield firstFit(value, options, root, found)) === undefined) return false
  for (const part of list(node['allOf'])) if (!(yield fits(value, part, root, found))) return false
  const type = node['type']
  const actual = typeName(value)
  if (type !== undefined) {
    const types: unknown[] = Array.isArray(type) ? type : [type]
    if (!types.includes(actual) && !(types.includes('integer') && Number.isInteger(value))) return false
  }
  if (actual === 'array') {
    for (const [i, item] of (value as unknown[]).entries()) if (!(yield fits(plain(item), itemOf(node, i), root, found))) return false
    return true
  }
  if (actual !== 'object') return true
  const names = Array.isArray(node['required']) ? (node['required'] as string[]) : []
  if (names.some((name) => own(value as object, name) === undefined)) return false
  const { fields, rest } = shapeOf(node, root)
  for (const [name, item] of Object.entries(value as object)) {
    if (item === undefined) continue
    const field = fields.get(name) ?? rest
    if (field === null || !(yield fits(plain(item), field, root, found))) return false
  }
  return true
}

function* firstFit(value: unknown, options: readonly JsonSchema[], root: JsonSchema, found: Found): Steps<JsonSchema | undefined> {
  for (const option of options) if (yield fits(value, option, root, found)) return option
  return undefined
}

function itemOf(node: JsonSchema, index: number): JsonSchema {
  const item = list(node['prefixItems'])[index] ?? node['items']
  return isNode(item) ? item : ANYTHING
}

/** A value as `JSON.stringify` would see it: a `Date` is its text. */
function plain(value: unknown): unknown {
  const toJson = (value as { toJSON?: unknown } | null | undefined)?.toJSON
  return typeof toJson === 'function' && typeof value === 'object' ? (value as { toJSON: () => unknown }).toJSON() : value
}

/** The node that says the most about this value: its `$ref` followed, the right option of a union taken. */
function nodeFor(value: unknown, node: JsonSchema, root: JsonSchema, found: Found): JsonSchema {
  const target = resolve(node, root)
  if (target !== node) return nodeFor(value, target, root, found)
  const options = list(node['anyOf'] ?? node['oneOf'])
  if (options.length === 0) return node
  const option = run(firstFit(value, options, root, found))
  return option === undefined ? ANYTHING : nodeFor(value, option, root, found)
}

/**
 * The value as the app receives it: plain JSON, with every declared field at every depth, null for
 * one that was left out, in the schema's order. So the app may read a field without asking whether
 * it is there. Throws a `TypeError` for a field that the schema does not have, and for what JSON
 * cannot carry, and a `TooDeepError` when the message with it would be too deep.
 */
export function complete(value: unknown, node: JsonSchema, root: JsonSchema): unknown {
  const found: Found = new Map()
  const within = new Set<object>()

  function* fill(raw: unknown, node: JsonSchema, place: Place | null): Steps<unknown> {
    const where = (): string => (place === null ? 'the value' : pathTo(place).join('.'))
    const value = plain(raw)
    if (value === null || value === undefined) return null
    if (typeof value === 'string' || typeof value === 'boolean') return value
    if (typeof value === 'number') {
      if (Number.isFinite(value)) return value
      throw new TypeError(`${where()} is ${value}, which JSON cannot carry`)
    }
    if (typeof value !== 'object') throw new TypeError(`${where()} is a ${typeof value}, which JSON cannot carry`)
    if (within.has(value)) throw new TypeError(`${where()} contains itself`)
    // One more for the message around it. Only here is it known what the schema and `toJSON` made of the fields.
    if (within.size + 2 > MAX_LEVELS) throw tooDeep(pyRepr(pathTo(place)[0] ?? ''))
    within.add(value)
    try {
      const described = nodeFor(value, node, root, found)
      if (Array.isArray(value)) {
        const items: unknown[] = []
        for (const [i, item] of (value as unknown[]).entries()) {
          items.push(yield fill(item, itemOf(described, i), { key: String(i), up: place }))
        }
        return items
      }
      // A Map, a Set, a Promise or bytes would arrive as {} or as nonsense.
      const kind = Object.prototype.toString.call(value).slice(8, -1)
      if (kind !== 'Object') throw new TypeError(`${where()} is a ${kind}, which JSON cannot carry`)
      const { fields, rest } = shapeOf(described, root)
      const out: [string, unknown][] = []
      for (const [name, field] of fields) out.push([name, yield fill(own(value, name), field, { key: name, up: place })])
      for (const [name, item] of Object.entries(value)) {
        if (fields.has(name) || item === undefined) continue
        if (rest === null) throw new TypeError(`${where()} has no field ${pyRepr(name)}`)
        out.push([name, yield fill(item, rest, { key: name, up: place })])
      }
      // Not by assignment: a field may be called __proto__.
      return Object.fromEntries(out)
    } finally {
      within.delete(value)
    }
  }
  return run(fill(value, node, null))
}
