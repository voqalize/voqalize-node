/**
 * Why a value from the app is refused, in the SDK's own words: the place and the reason, and never
 * the value. What a schema library says may quote it, and so may a path that the library made. So
 * only names that the schema declares are written, and `*` for a key that the app chose.
 */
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
    if (inArray) {
      const item = list(node['prefixItems'])[Number(key)] ?? node['items']
      if (isNode(item)) found.push(item)
      continue
    }
    const properties = node['properties']
    if (isNode(properties) && Object.hasOwn(properties, key)) {
      declared = true
      if (isNode(properties[key])) found.push(properties[key])
    } else if (isNode(node['additionalProperties'])) {
      found.push(node['additionalProperties'])
    }
  }
  return { nodes: found, declared }
}

/** The types that the schema allows here; empty when it does not say. */
const typesOf = (nodes: readonly JsonSchema[]): Set<string> =>
  new Set(nodes.flatMap((node) => {
    const type = node['type']
    return Array.isArray(type) ? type.map(String) : typeof type === 'string' ? [type] : []
  }))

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
 * The first number that must not reach the brain, whatever the schema's library would do with it: it
 * would arrive as another number than the app sent, or as none. A decimal may be as large as it likes.
 */
export function badNumber(value: unknown, root: JsonSchema): string | null {
  const search = (at: unknown, near: readonly JsonSchema[], path: Path): string | null => {
    const nodes = spread(near, root)
    if (typeof at === 'number') {
      const types = typesOf(nodes)
      if (types.size === 0) return null
      const why = !Number.isFinite(at) ? notFinite(types) : isLong(at) && !types.has('number') ? LONG : null
      return why === null ? null : `${pyRepr(written(path, value, root))} is ${why}`
    }
    if (typeof at !== 'object' || at === null) return null
    for (const [key, item] of Object.entries(at)) {
      const next = below(nodes, key, Array.isArray(at)).nodes
      const found = next.length === 0 ? null : search(item, next, [...path, key])
      if (found !== null) return found
    }
    return null
  }
  return search(value, [root], [])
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
