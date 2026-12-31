/** A tool's schema as the model is told of it, and the check of its arguments. */
import { AsyncSchemaError, depthReason, isNode, objectSchema, problems, resolve, validateNow, type JsonSchema } from '../internal/standard-schema.ts'
import { errorMessage } from '../internal/safe-text.ts'
import type { Schema } from '../schema.ts'

/** Keywords that hold schemas by name: what is in them is no keyword. */
const NAMED = new Set(['properties', 'patternProperties', 'dependentSchemas', '$defs', 'definitions'])
/** Keywords that hold values, which may look like anything. */
const VALUES = new Set(['default', 'const', 'enum', 'examples'])

/** The input of a tool: the parameters without the schema's own title, as in Python, and that title. */
export function parametersOf(what: string, schema: Schema): { parameters: JsonSchema; title: string | null } {
  const { title, ...rest } = inPlace(objectSchema(what, schema, 'input'))
  return {
    parameters: { ...rest, type: rest['type'] ?? 'object', properties: rest['properties'] ?? {} },
    title: typeof title === 'string' ? title : null,
  }
}

/** The result of a tool. It may be anything, and it is the input side, as Python's is. */
export function returnsOf(what: string, schema: Schema): JsonSchema {
  const write = (schema as Partial<Schema> | null | undefined)?.['~standard']?.jsonSchema?.input
  if (typeof write !== 'function') throw new TypeError(`${what}: output must be a schema with Standard JSON Schema, as zod 4 has`)
  let root: JsonSchema
  try {
    root = write({ target: 'draft-2020-12' })
  } catch (error) {
    throw new TypeError(`${what}: output cannot be written as JSON Schema: ${errorMessage(error)}`, { cause: error })
  }
  return inPlace(root)
}

/**
 * The schema with every reference written out where it stands: not every provider follows them. A part that
 * contains itself has no end that way, so references to it stay, and `$defs` at the top holds it, written out
 * in the same way.
 */
function inPlace(root: JsonSchema): JsonSchema {
  const names = recursiveRefs(root)
  const write = (at: JsonSchema): JsonSchema => rewrite(at, (ref, node) => {
    const { $ref: _, ...beside } = node
    // What stands beside a reference counts, such as a description of its own.
    if (names.has(ref)) return { ...beside, $ref: `#/$defs/${pointer(names.get(ref)!)}` }
    return write({ ...body(ref, root), ...beside })
  })
  const { $ref: ref, ...beside } = root
  // At the top even a schema that contains itself is written out: it must be an object there.
  const top = write(isLocal(ref) ? withoutDefinitions({ ...body(ref, root), ...beside }) : withoutDefinitions(root))
  if (names.size === 0) return top
  return { ...top, $defs: Object.fromEntries([...names].map(([each, name]) => [name, write(body(each, root))])) }
}

const isLocal = (ref: unknown): ref is string => typeof ref === 'string' && ref.startsWith('#')
const pointer = (name: string): string => encodeURIComponent(name.replaceAll('~', '~0').replaceAll('/', '~1'))
const body = (ref: string, root: JsonSchema): JsonSchema => withoutDefinitions(resolve({ $ref: ref }, root))

/** The references that lead back to themselves, each with the name it gets in `$defs`. */
function recursiveRefs(root: JsonSchema): ReadonlyMap<string, string> {
  const uses = new Map<string, ReadonlySet<string>>()
  const follow = (node: JsonSchema): ReadonlySet<string> => {
    const found = new Set<string>()
    rewrite(node, (ref, at) => (found.add(ref), at))
    for (const ref of found) {
      if (uses.has(ref)) continue
      uses.set(ref, found) // so that it is not followed again
      uses.set(ref, follow(body(ref, root)))
    }
    return found
  }
  follow(withoutDefinitions(root))
  const names = new Map<string, string>()
  for (const ref of uses.keys()) {
    const reached = new Set(uses.get(ref))
    for (const next of reached) for (const more of uses.get(next) ?? []) reached.add(more)
    if (!reached.has(ref)) continue
    let name = ref === '#' ? 'Self' : decodeURIComponent(ref.slice(ref.lastIndexOf('/') + 1)).replaceAll('~1', '/').replaceAll('~0', '~')
    while ([...names.values()].includes(name)) name += '_'
    names.set(ref, name)
  }
  return names
}

/** A copy of the schema with each node that has a local reference replaced by what `replace` gives. */
function rewrite(at: JsonSchema, replace: (ref: string, node: JsonSchema) => JsonSchema): JsonSchema {
  const each = (value: unknown): unknown =>
    Array.isArray(value) ? value.map(each) : isNode(value) ? rewrite(value, replace) : value
  // Not by assignment below: a field may be called __proto__.
  const copy = Object.fromEntries(Object.entries(at).map(([key, value]): [string, unknown] => {
    if (VALUES.has(key)) return [key, value]
    if (!NAMED.has(key) || !isNode(value)) return [key, each(value)]
    return [key, Object.fromEntries(Object.entries(value).map(([name, field]) => [name, each(field)]))]
  }))
  return isLocal(at['$ref']) ? replace(at['$ref'], copy) : copy
}

const withoutDefinitions = ({ $defs: _, definitions: __, $schema: ___, ...rest }: JsonSchema): JsonSchema => rest

/** The arguments as the schema gives them back. Throws with a line for the model, which names the field. */
export function checkArguments<Input>(schema: Schema<unknown, Input>, args: unknown): Input {
  let result: ReturnType<typeof validateNow<Input>>
  try {
    result = validateNow(schema, args)
  } catch (error) {
    const deep = depthReason(error, args)
    if (deep !== null) throw new TypeError(`invalid arguments: ${deep}`)
    throw error
  }
  if (result.issues === undefined) return result.value
  throw new TypeError(`invalid arguments: ${problems(result.issues).replace(/[\r\n]+/g, ' ')}`)
}

export { AsyncSchemaError }
