/**
 * Why a value from the app is refused, in the SDK's own words: the place and the reason, and never
 * the value. What a schema library says may quote it, and so may a path that the library made. So
 * only names that the schema declares are written, and `*` for a key that the app chose.
 */
import { run, type Steps } from './depth.ts'
import { pyRepr } from './py-repr.ts'
import { isNode, list, resolve, type JsonSchema } from './standard-schema.ts'

const LONG = 'a whole number beyond 2^53, which JavaScript cannot hold exactly: send long ids as text'
const NOT_FINITE = 'NaN or an infinity, which is not a number that can be used'

/** A number of more than 308 digits arrives as an infinity, too. */
const notFinite = (types: ReadonlySet<string>): string =>
  types.has('integer') && !types.has('number') ? `${NOT_FINITE}: send long ids as text` : NOT_FINITE

type Path = readonly (string | number)[]

/** Every node that speaks about the same value: references followed, and the options of unions. */
function spread(nodes: readonly JsonSchema[], root: JsonSchema): JsonSchema[] {
  const all = new Set<JsonSchema>()
  const visit = (node: JsonSchema): void => {
    if (all.has(node)) return
    all.add(node)
    if (typeof node['$ref'] === 'string') visit(resolve(node, root))
    for (const keyword of ['anyOf', 'oneOf', 'allOf']) list(node[keyword]).forEach(visit)
  }
  nodes.forEach(visit)
  return [...all]
}

/** What the schema says about one key or place of a value, and whether it is there by name. */
function below(nodes: readonly JsonSchema[], key: string, inArray: boolean): { nodes: JsonSchema[]; declared: boolean } {
  const found: JsonSchema[] = []
  let declared = inArray
  for (const node of nodes) {
    // A union or a reference says nothing itself: what it holds is in `nodes` too.
    if (POINTS.some((keyword) => Object.hasOwn(node, keyword))) continue
    const types = typesOf([node])
    if (types.size > 0 && !types.has(inArray ? 'array' : 'object')) continue
    if (inArray) {
      const item = list(node['prefixItems'])[Number(key)] ?? node['items'] ?? ANYTHING
      if (item !== false) found.push(isNode(item) ? item : ANYTHING)
      continue
    }
    const properties = node['properties']
    if (isNode(properties) && Object.hasOwn(properties, key)) {
      declared = true
      found.push(isNode(properties[key]) ? properties[key] : ANYTHING)
      continue
    }
    // Without a word on more fields, one that is not declared is mostly dropped. `badNumber` looks whether it was.
    const more = node['additionalProperties'] ?? (isNode(properties) ? false : ANYTHING)
    if (more !== false) found.push(isNode(more) ? more : ANYTHING)
  }
  return { nodes: found, declared }
}
const POINTS = ['$ref', 'anyOf', 'oneOf', 'allOf']
const ANYTHING: JsonSchema = {}

/** The types that the schema allows here; empty when it does not say. */
const typesOf = (nodes: readonly JsonSchema[]): Set<string> =>
  new Set(nodes.flatMap((node) => {
    const type = node['type']
    return Array.isArray(type) ? type.map(String) : typeof type === 'string' ? [type] : []
  }))

/** The types that a value may have here, by all that the schema says; null when any value may be here. */
function kindsOf(node: JsonSchema, root: JsonSchema, open: ReadonlySet<JsonSchema> = new Set()): ReadonlySet<string> | null {
  if (open.has(node)) return null
  const inside = new Set([...open, node])
  const of = (each: JsonSchema) => kindsOf(each, root, inside)
  const said = [node['type'] === undefined ? null : typesOf([node]), ...list(node['allOf']).map(of)]
  if (typeof node['$ref'] === 'string') said.push(of(resolve(node, root)))
  for (const keyword of ['anyOf', 'oneOf']) {
    if (Array.isArray(node[keyword])) said.push(either(list(node[keyword]).map(of)))
  }
  // Each of these must hold. A whole number is a number, too.
  return said.reduce((all, more) => {
    if (all === null || more === null) return all ?? more
    const both = [...all].filter((kind) => more.has(kind) || (kind === 'integer' && more.has('number')))
    return new Set(more.has('integer') && all.has('number') ? [...both, 'integer'] : both)
  }, null)
}

const either = (options: readonly (ReadonlySet<string> | null)[]): ReadonlySet<string> | null =>
  options.reduce((all, more) => (all === null || more === null ? null : new Set([...all, ...more])), new Set<string>())

const typeName = (value: unknown): string =>
  value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value

const isLong = (value: unknown): boolean => Number.isInteger(value) && !Number.isSafeInteger(value)

/** A path as text, with only the names that the schema declares. */
function written(path: Path, value: unknown, root: JsonSchema): string {
  let nodes = [root]
  let at = value
  return path.map((part) => {
    const next = below(spread(nodes, root), String(part), Array.isArray(at) && /^\d+$/.test(String(part)))
    nodes = next.nodes
    at = typeof at === 'object' && at !== null && Object.hasOwn(at, part) ? (at as Record<string, unknown>)[part] : undefined
    return next.declared ? String(part) : '*'
  }).join('.')
}

/**
 * The first number that must not reach the brain, whatever the schema's library would do with it.
 *
 * - A whole number beyond 2^53 is another number by now, and Python keeps it exactly. It passes only in
 *   a field that is for decimals and nothing else, where Python rounds it too: a field that takes
 *   anything, or text as well, is where ids are.
 * - NaN and the infinities do not pass in a field with a type. Where anything may be, they do.
 *
 * `kept` is what the library made of the value. Call again with it: a number where the schema has no
 * field is nothing to refuse, unless the library passed it on.
 */
export function badNumber(value: unknown, root: JsonSchema, kept?: unknown): string | null {
  function* search(at: unknown, near: readonly JsonSchema[], path: Path, left: unknown): Steps<string | null> {
    if (typeof at === 'number') {
      const kinds = near.length === 0 ? null : either(near.map((node) => kindsOf(node, root)))
      const decimal = kinds !== null && kinds.has('number') && !kinds.has('integer') && !kinds.has('string')
      const passes = near.length === 0 && left !== at
      const why = isLong(at) && !decimal && !passes ? LONG : !Number.isFinite(at) && kinds !== null ? notFinite(kinds) : null
      return why === null ? null : `${pyRepr(written(path, value, root))} is ${why}`
    }
    if (typeof at !== 'object' || at === null) return null
    const nodes = spread(near, root)
    for (const [key, item] of Object.entries(at)) {
      const was = typeof left === 'object' && left !== null && Object.hasOwn(left, key) ? (left as Record<string, unknown>)[key] : undefined
      const found = yield search(item, below(nodes, key, Array.isArray(at)).nodes, [...path, key], was)
      if (found !== null) return found as string
    }
    return null
  }
  return run(search(value, [root], [], kept))
}

/** What is wrong at one place of a value that the schema refused. */
export function reasonAt(path: Path, value: unknown, root: JsonSchema): string {
  let nodes = spread([root], root)
  let at = value
  let isThere = true
  for (const part of path) {
    nodes = spread(below(nodes, String(part), Array.isArray(at)).nodes, root)
    isThere = typeof at === 'object' && at !== null && Object.hasOwn(at, part)
    at = isThere ? (at as Record<string, unknown>)[part] : undefined
  }
  const where = path.length === 0 ? 'the payload' : pyRepr(written(path, value, root))
  if (!isThere) return `${where} is missing`
  const types = typesOf(nodes)
  if (typeof at === 'number' && !Number.isFinite(at)) return `${where} is ${notFinite(types)}`
  if (isLong(at)) return `${where} is ${LONG}`
  const wanted = [...types].filter((type) => TYPES.has(type))
  const is = typeName(at)
  if (wanted.length > 0 && !wanted.includes(is) && !(wanted.includes('integer') && Number.isInteger(at))) {
    return `${where} must be of type ${wanted.join(' or ')}, and is ${is}`
  }
  return `${where} is not what the schema allows`
}
const TYPES = new Set(['string', 'number', 'integer', 'boolean', 'null', 'array', 'object'])
