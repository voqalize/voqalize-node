/**
 * `voqalize types`: TypeScript for the app, from the actions and events of a brain's module.
 *
 * The text is the one that Python's command writes for the same shapes. An action is total, because
 * it sends null for what was left out. An event is not: the app may leave out what has a default. A
 * shape that both use is total.
 */
import { statSync, writeFileSync } from 'node:fs'
import { resolve as resolvePath } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ActionDefinition } from '../actions.ts'
import type { EventDefinition } from '../app-events.ts'
import { placeOf } from '../internal/declared.ts'
import { pyStrip } from '../internal/py-space.ts'
import { errorMessage } from '../internal/safe-text.ts'
import { isNode, list, objectSchema, resolve, shapeOf, type JsonSchema } from '../internal/standard-schema.ts'
import type { Schema } from '../schema.ts'
import { byCodePoint } from '../stage/spec-json.ts'
import { generate } from './stage.ts'
import { CliError, type CliArguments, type CliOutput } from './commands.ts'

export async function runTypes(args: CliArguments, output: CliOutput): Promise<number> {
  const text = (name: string): string | undefined => args.flags[name] as string | undefined
  // As in Python, one that is empty is as if it were not there.
  const out = text('out') || undefined
  const scene = text('scene')
  if (scene) {
    if (!out) {
      output.stderr('voqalize types --scene: say where with -o\n')
      return 1
    }
    return generate(scene, { brain: out }, output)
  }
  const [target] = args.positionals['module'] ?? []
  if (!target) throw new CliError('name the module that declares your actions')
  const { actions, events } = definitionsIn(await load(target))
  if (actions.length === 0 && events.length === 0) {
    throw new CliError(`${target} exports nothing that defineAction or defineEvent returned`)
  }
  const file = render(actions, events, {
    union: text('union-name')!,
    eventUnion: text('event-union-name')!,
    source: target,
    command: `voqalize types ${target}${out === undefined ? '' : ` -o ${out}`}`,
  })
  if (out === undefined) {
    output.stdout(file)
    return 0
  }
  writeFileSync(out, file)
  const counted = [tally(actions.length, 'action'), tally(events.length, 'event')].filter((part) => !part.startsWith('0 '))
  output.stderr(`${counted.join(', ')} → ${out}\n`)
  return 0
}

const tally = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`

// ─── Loading ──────────────────────────────────────────────────────────────────

async function load(target: string): Promise<object> {
  const path = resolvePath(target)
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) throw new CliError(`no such file: ${target}`)
  try {
    return (await import(pathToFileURL(path).href)) as object
  } catch (error) {
    throw new CliError(`cannot import ${target}: ${errorMessage(error)}`)
  }
}

/** A definition with the name of its type in the file. */
interface Named {
  readonly name: string
  readonly wire: string
  readonly schema: Schema
}

/** What the module exports, in the order of declaration: a module gives its exports by alphabet. */
export function definitionsIn(module: object): { actions: Named[]; events: Named[] } {
  const found = new Map<unknown, { place: number; name: string }>()
  for (const [name, value] of Object.entries(module)) {
    const place = placeOf(value)
    // The same definition may be exported twice. `default` is not a name.
    if (place !== null && (!found.has(value) || found.get(value)!.name === 'default')) found.set(value, { place, name })
  }
  const actions: Named[] = []
  const events: Named[] = []
  for (const [value, { name }] of [...found].sort(([, a], [, b]) => a.place - b.place)) {
    const definition = value as ActionDefinition | EventDefinition
    const wire = 'command' in definition ? definition.command : definition.event
    ;('command' in definition ? actions : events).push({
      name: name === 'default' || !TYPE_NAME.test(name) ? pascalCase(wire) : name,
      wire,
      schema: definition.schema,
    })
  }
  return { actions, events }
}

const TYPE_NAME = /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u

function pascalCase(wire: string): string {
  const name = wire.split(/[^\p{ID_Continue}]+|_/u).map((part) => part.slice(0, 1).toUpperCase() + part.slice(1)).join('')
  if (!TYPE_NAME.test(name)) throw new CliError(`export '${wire}' under a name that can be the name of a type`)
  return name
}

// ─── Pieces of TypeScript ─────────────────────────────────────────────────────

/** A string as TypeScript, with the quotes that a frontend uses where it can. */
function literal(value: unknown): string {
  if (typeof value === 'string' && !/['\\\p{Cc}\u2028\u2029]/u.test(value)) return `'${value}'`
  return ascii(JSON.stringify(value))
}

/** As Python's `json.dumps` writes it. */
const ascii = (json: string): string =>
  json.replace(/[\x7f-\uffff]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`)

const propertyName = (name: string): string => (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : ascii(JSON.stringify(name)))

/** What Python's `splitlines` takes for the end of a line. */
const LINE_END = /\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/

/** A description as JSDoc. Marks of reStructuredText become Markdown, as in Python. */
function doc(text: unknown, indent: string): string[] {
  if (typeof text !== 'string' || text === '') return []
  // The zero-width space keeps the end of a comment inside the comment.
  const body = text.replace(/:[a-z:]+:`~?([^`]+)`/g, '`$1`').replaceAll('``', '`').replaceAll('*/', '*\u200b/')
  const lines = pyStrip(body).split(LINE_END)
  if (lines.length === 1) return [`${indent}/** ${lines[0]} */`]
  return [`${indent}/**`, ...lines.map((line) => `${indent} *${pyStrip(`x${line}`) === 'x' ? '' : ` ${pyStrip(`x${line}`).slice(1)}`}`), `${indent} */`]
}

/** `UiAction` → `UI_ACTION`. */
const upperSnake = (name: string): string =>
  name.replace(/(.)([A-Z][a-z]+)/g, '$1_$2').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase()

// ─── Shapes ───────────────────────────────────────────────────────────────────

/** One of the schemas: the names that its references stand for are looked up in it. */
interface Source {
  readonly root: JsonSchema
  /** The type of the root itself, for a schema that holds itself. */
  readonly name: string
  /** Whether every field is there. */
  readonly total: boolean
}

/** The named shapes that were reached, each with where it was found. */
type Shapes = Map<string, { readonly node: JsonSchema; readonly source: Source }>

/** The parts of the union that a node is; most have one part. Named shapes on the way are added to `shapes`. */
function partsOf(node: JsonSchema, source: Source, shapes: Shapes, indent: string, open: readonly JsonSchema[] = []): string[] {
  const again = (inner: JsonSchema): string[] => partsOf(inner, source, shapes, indent, open)
  const ref = node['$ref']
  if (typeof ref === 'string') {
    const target = resolve(node, source.root)
    if (target === resolve(source.root, source.root) || target === source.root) return [source.name]
    const name = decodeURIComponent(ref.split('/').at(-1)!).replaceAll('~1', '/').replaceAll('~0', '~')
    // zod calls a shape that holds itself and has no name __schema0, by its place in one schema.
    if (TYPE_NAME.test(name) && !/^__schema\d+$/.test(name)) {
      if (!shapes.has(name)) {
        shapes.set(name, { node: target, source })
        declare(name, target, source, shapes)
      }
      return [name]
    }
    if (open.includes(target)) {
      throw new CliError(`${source.name}: a shape that holds itself needs a name; in zod: .meta({ id: 'Node' })`)
    }
    return partsOf(target, source, shapes, indent, [...open, target])
  }
  if ('const' in node) return [literal(node['const'])]
  const values = node['enum']
  if (Array.isArray(values) && values.length > 0) return unique(values.map(literal))
  const members = [...list(node['anyOf']), ...(list(node['anyOf']).length === 0 ? list(node['oneOf']) : [])]
  if (members.length > 0) return unique(members.flatMap(again))
  const kind = node['type']
  if (Array.isArray(kind)) return unique(kind.flatMap((type: unknown) => again({ ...node, type })))
  if (kind === 'array') {
    const items = node['items']
    if (!isNode(items)) return ['unknown[]']
    const parts = again(items)
    const inner = parts.join(' | ')
    return [inner.includes('|') && !(parts.length === 1 && inner.startsWith('{')) ? `(${inner})[]` : `${inner}[]`]
  }
  const shape = shapeOf(node, source.root)
  if (shape.type === 'object') {
    if (shape.fields.size > 0) return [inline(node, source, shapes, indent, open)]
    if (isNode(node['properties']) && shape.rest === null) return ['Record<string, never>']
    return [`Record<string, ${shape.rest === null ? 'unknown' : again(shape.rest).join(' | ')}>`]
  }
  if (kind === 'integer' || kind === 'number') return ['number']
  return [kind === 'string' || kind === 'boolean' || kind === 'null' ? kind : 'unknown']
}

const unique = (parts: readonly string[]): string[] => [...new Set(parts)]

/** The fields of an object: name, mark and type of each. */
function fieldsOf(node: JsonSchema, source: Source, shapes: Shapes, indent: string, open: readonly JsonSchema[] = []) {
  const { fields, required } = shapeOf(node, source.root)
  return [...fields].map(([name, field]) => {
    const parts = partsOf(field, source, shapes, indent, open)
    const isThere = required.has(name)
    // What an action leaves out, it sends as null.
    const all = source.total && !isThere && !parts.includes('unknown') ? unique([...parts, 'null']) : parts
    return { name, optional: !source.total && !isThere, parts: all, description: field['description'] }
  })
}

/** An object that has no name. Python has none of these: every model is a class. */
function inline(node: JsonSchema, source: Source, shapes: Shapes, indent: string, open: readonly JsonSchema[]): string {
  const fields = fieldsOf(node, source, shapes, indent, open)
  return `{ ${fields.map((field) => `${propertyName(field.name)}${field.optional ? '?' : ''}: ${field.parts.join(' | ')}`).join('; ')} }`
}

/** One named type. */
function declare(name: string, node: JsonSchema, source: Source, shapes: Shapes): string[] {
  const head = doc(node['description'], '')
  const { type, fields } = shapeOf(node, source.root)
  if (type !== 'object' || fields.size === 0) {
    const text = partsOf(node, source, shapes, '').join(' | ')
    return [...head, `export type ${name} = ${text};`]
  }
  const lines = fieldsOf(node, source, shapes, '  ').flatMap((field, i) => [
    ...(i === 0 ? [] : ['']),
    ...doc(field.description, '  '),
    `  ${propertyName(field.name)}${field.optional ? '?' : ''}: ${field.parts.join(' | ')};`,
  ])
  return [...head, `export interface ${name} {`, ...lines, '}']
}

/** A shape in both directions is written as actions send it, so an event must take it like that. */
function mustTake(name: string, sent: Shapes, received: Shapes): void {
  const [out, into] = [sent.get(name)!, received.get(name)!]
  const typeOf = ({ node, source }: { node: JsonSchema; source: Source }): string[] => partsOf(node, source, new Map([...sent, ...received]), '')
  if (shapeOf(out.node, out.source.root).fields.size === 0 && !typeOf(out).every((part) => typeOf(into).includes(part))) {
    throw new CliError(`an action sends ${name} as ${typeOf(out).join(' | ')}, and an event takes ${typeOf(into).join(' | ')}: give the two a shape each`)
  }
  const outFields = fieldsOf(out.node, { ...out.source, total: true }, new Map(sent), '')
  const intoFields = new Map(fieldsOf(into.node, { ...into.source, total: false }, new Map(received), '').map((field) => [field.name, field]))
  const wrong = outFields.find(({ name: field, parts }) => {
    const takes = intoFields.get(field)?.parts
    return takes === undefined || !(takes.includes('unknown') || parts.every((part) => takes.includes(part)))
  })
  if (wrong !== undefined) {
    throw new CliError(
      `an action sends ${name} with '${wrong.name}' as ${wrong.parts.join(' | ')}, and an event does not take that. `
      + 'Make it so in the schema (for a field that may be left out, in zod: .nullish()), or give the two a shape each',
    )
  }
}

// ─── The file ─────────────────────────────────────────────────────────────────

interface Names {
  readonly union: string
  readonly eventUnion: string
  readonly source: string
  readonly command: string
}

/** The whole file: the shapes, then each direction's union and helpers. */
export function render(actions: readonly Named[], events: readonly Named[], { union, eventUnion, source, command }: Names): string {
  const lines = [
    `// Generated from ${source} by \`voqalize types\`. Do not edit — regenerate with:`,
    `//   ${command}`,
    '//',
    '// Every field of an action is present on the wire, `null` included, so nothing',
    '// there is optional and no runtime validation is needed to narrow on `command`.',
    '',
  ]
  const declared = new Map<string, string>()
  const add = (name: string, declaration: readonly string[]): boolean => {
    const text = declaration.join('\n')
    const before = declared.get(name)
    if (before !== undefined && before !== text) throw new CliError(`two different shapes are called ${name}`)
    declared.set(name, text)
    return before === undefined
  }
  const top = ({ name, wire, schema }: Named, total: boolean, shapes: Shapes): void => {
    const root = objectSchema(wire, schema, total ? 'output' : 'input')
    if (declared.has(name)) throw new CliError(`two different shapes are called ${name}`)
    const own: Shapes = new Map()
    const text = declare(name, resolve(root, root), { root, name, total }, own)
    add(name, text)
    for (const line of text) lines.push(line)
    lines.push('')
    // The same name must mean the same shape in every schema.
    for (const [nested, found] of own) {
      const known = shapes.get(nested)
      if (known === undefined) shapes.set(nested, found)
      else if (textOf(nested, known) !== textOf(nested, found)) throw new CliError(`two different shapes are called ${nested}`)
    }
  }
  const textOf = (name: string, { node, source: from }: { node: JsonSchema; source: Source }): string =>
    declare(name, node, from, new Map([[name, { node, source: from }]])).join('\n')

  const sent: Shapes = new Map()
  const received: Shapes = new Map()
  for (const action of actions) top(action, true, sent)
  for (const event of events) top(event, false, received)
  for (const name of received.keys()) if (sent.has(name)) mustTake(name, sent, received)

  const nested = new Map([...received, ...sent])
  const names = [...nested.keys()].sort(byCodePoint)
  const fresh = names.map((name) => {
    const { node, source: from } = nested.get(name)!
    const text = declare(name, node, from, new Map(nested))
    return add(name, text) ? [...text, ''] : []
  }).flat()
  if (fresh.length > 0) {
    lines.push('// ── Shapes used by the messages above ──────────────────────────────', '', ...fresh)
  }
  if (actions.length > 0) for (const line of actionHelpers(actions, union)) lines.push(line)
  if (events.length > 0) for (const line of eventHelpers(events, eventUnion)) lines.push(line)
  return lines.join('\n')
}

function actionHelpers(actions: readonly Named[], union: string): string[] {
  const all = `${upperSnake(union)}_COMMANDS`
  return [
    '/** Everything the brain can put on screen, discriminated by `command`. */',
    `export type ${union} =`,
    `${actions.map(({ name, wire }) => `  | { command: ${literal(wire)}; payload: ${name} }`).join('\n')};`,
    '',
    `export type ${union}Command = ${union}['command'];`,
    '',
    `export const ${all}: readonly ${union}Command[] = [`,
    ...actions.map(({ wire }) => `  ${literal(wire)},`),
    '];',
    '',
    `const _known = new Set<string>(${all});`,
    '',
    '/**',
    ' * Narrow a `ui-command` off the wire. Returns null for a command this file',
    ' * does not declare — a page and a brain ship separately, and an older page',
    ' * receiving a newer action should ignore it, not throw.',
    ' */',
    `export function as${union}(command: string, payload: unknown): ${union} | null {`,
    `  return _known.has(command) ? ({ command, payload } as ${union}) : null;`,
    '}',
    '',
    '/**',
    " * Call this in a `switch`'s default arm. Adding an action then fails to",
    ' * compile here until the new case is handled — which is the whole point of',
    ' * generating this file.',
    ' */',
    `export function unhandled${union}(action: never): never {`,
    '  throw new Error(`Unhandled action: ${JSON.stringify(action)}`);',
    '}',
    '',
  ]
}

function eventHelpers(events: readonly Named[], union: string): string[] {
  const all = `${upperSnake(union)}_NAMES`
  return [
    '/** Everything the person can do on screen, discriminated by `event`. */',
    `export type ${union} =`,
    `${events.map(({ name, wire }) => `  | { event: ${literal(wire)}; payload: ${name} }`).join('\n')};`,
    '',
    `export type ${union}Name = ${union}['event'];`,
    '',
    `export const ${all}: readonly ${union}Name[] = [`,
    ...events.map(({ wire }) => `  ${literal(wire)},`),
    '];',
    '',
    '/**',
    " * Send one thing the person did. `send` is a pipecat client's `sendUIEvent`,",
    ' * or null before the call connects — a gesture made off-call is dropped,',
    ' * which is right: there is no brain that missed it.',
    ' *',
    ' * The name picks the payload type, so a field renamed in Python stops',
    ' * compiling here rather than arriving as a shape the brain discards.',
    ' */',
    `export function send${union}(`,
    '  send: ((event: string, payload?: unknown) => void) | null | undefined,',
    `  event: ${union},`,
    '): void {',
    '  send?.(event.event, event.payload);',
    '}',
    '',
  ]
}
