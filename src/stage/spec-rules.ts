/**
 * What makes a document a Stage Spec: Python's models of `spec.py`, with the checks of pydantic that they
 * use, its order and its words. A refused document gives every error at once, one per line, each with its
 * path in front: `moves.0.args.1.name: Field required`. Not exported.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { pyRepr } from '../internal/py-repr.ts'
import { pyStrip } from '../internal/py-space.ts'
import { ReadOnlySet } from '../internal/read-only-set.ts'
import { MAX_ARGS, MAX_TOOL_ARGS, Move, MoveSet } from './moves.ts'
import { MoveClass } from './policy.ts'
import { byCodePoint, parseSpecText, pyEqual, type Py, type PyDict } from './spec-json.ts'

/** How many entries of a list the model reads at once, unless the slice says otherwise. */
export const WINDOW = 20

/** Where a plugin runs. */
export type PluginSide = 'brain' | 'page'

/** The most that a plugin may change, by where it runs. */
export const PLUGIN_CLASSES: Readonly<Record<PluginSide, ReadonlySet<MoveClass>>> = Object.freeze({
  brain: new ReadOnlySet([MoveClass.LOOK]),
  page: new ReadOnlySet([MoveClass.LOOK, MoveClass.NAVIGATE, MoveClass.REVERSIBLE]),
})

/** The longest that a plugin may run, by where it runs. */
export const PLUGIN_DEADLINES_MS: Readonly<Record<PluginSide, number>> = Object.freeze({ brain: 20, page: 5_000 })

/** The folder of the kits that come with this SDK, one `<id>.json` each. */
export const KITS_DIR: string = fileURLToPath(new URL('../../src/stage/kits', import.meta.url))
/** The JSON Schema that Python makes of its models, as `voqalize stage schema` prints it. */
export const SCHEMA_FILE: string = fileURLToPath(new URL('../../src/stage/stage.schema.json', import.meta.url))

// ── What a checked document holds: every field, by its name in the JSON ─────────────────────────────

type Scalar = 'string' | 'integer' | 'number' | 'boolean'
export type Reacting = 'silent' | 'note' | 'speak'

export interface ItemData {
  type: Scalar
  enum: string[] | null
}
export interface ArgData {
  name: string
  type: Scalar | 'array'
  items: ItemData | null
  enum: string[] | null
  optional: boolean
  default: null | string | bigint | number | boolean
  doc: string
}
export interface MoveData {
  id: string
  verb: string | null
  class: MoveClass
  args: ArgData[]
  say: string
  claims: string[]
  objects: string[]
  doc: string
  notes: string[]
}
export interface FieldData {
  name: string
  type: Scalar | 'array' | 'object'
  items: ItemData | null
  fields: FieldData[] | null
  enum: string[] | null
  optional: boolean
  private: boolean
  doc: string
}
export interface SliceData {
  id: string
  fields: FieldData[]
  window: bigint
  doc: string
}
export interface EventData {
  id: string
  slice: string
  op: 'set' | 'merge' | 'clear'
  note: string
  react: Reacting
  ask: string
  doc: string
}
export interface ReactionData {
  react: Reacting
  ask: string
}
export interface KitData {
  kit: bigint
  id: string
  version: string
  doc: string
  moves: MoveData[]
  slices: SliceData[]
  events: EventData[]
}
export interface KitUseData {
  id: string
  major: bigint
  moves: string[] | null
  events: Map<string, ReactionData>
}
export interface PluginData {
  name: string
  major: bigint
  side: PluginSide
  class: MoveClass
  args: ArgData[]
  output: FieldData[]
  egress: string[]
  deadline_ms: bigint
  pii: boolean
  doc: string
}
export interface SpecData {
  $schema: string | null
  stage: bigint
  id: string
  languages: string[]
  kits: KitUseData[]
  moves: MoveData[]
  slices: SliceData[]
  events: EventData[]
  plugins: PluginData[]
}

// ── The kinds of value ──────────────────────────────────────────────────────────────────────────────

interface Problem {
  readonly path: readonly string[]
  readonly message: string
}

/** Thrown where a value is refused and nothing more can be said about it. */
class Refusal extends Error {
  readonly problems: readonly Problem[]
  constructor(problems: readonly Problem[]) {
    super('refused')
    this.problems = problems
  }
}

type Path = readonly string[]
/** Checks a value and gives it as the model holds it. Throws a `Refusal`. */
type Kind = (value: Py, path: Path) => unknown

const refuse = (path: Path, message: string): never => {
  throw new Refusal([{ path, message }])
}

/** Runs every check, and refuses with the problems of all of them. */
function all<T>(checks: Iterable<() => T>): T[] {
  const out: T[] = []
  const problems: Problem[] = []
  for (const check of checks) {
    try {
      out.push(check())
    } catch (error) {
      if (!(error instanceof Refusal)) throw error
      // One by one: a spec can have more problems than a call takes arguments.
      for (const problem of error.problems) problems.push(problem)
    }
  }
  if (problems.length > 0) throw new Refusal(problems)
  return out
}

const string: Kind = (value, path) => (typeof value === 'string' ? value : refuse(path, 'Input should be a valid string'))

const matching = (pattern: RegExp): Kind => (value, path) => {
  const text = string(value, path) as string
  return pattern.test(text) ? text : refuse(path, `String should match pattern '${pattern.source}'`)
}

/** Whether pydantic holds this whole number in 64 bits. */
const isSmall = (value: bigint): boolean => BigInt.asIntN(64, value) === value
const TOO_LONG = 'Unable to parse input string as an integer, exceeded maximum size'

/** A whole number, as pydantic takes one: also `true`, `5.0`, `"5"` and `" 5.00 "`. */
function integer(value: Py, path: Path): bigint {
  if (typeof value === 'bigint') return value
  if (typeof value === 'boolean') return BigInt(value)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return refuse(path, 'Input should be a finite number')
    if (!Number.isInteger(value)) return refuse(path, 'Input should be a valid integer, got a number with a fractional part')
    return isSmall(BigInt(value)) ? BigInt(value) : refuse(path, TOO_LONG)
  }
  if (typeof value !== 'string') return refuse(path, 'Input should be a valid integer')
  const text = value.replace(/^\p{White_Space}+/u, '').replace(/(?<!\p{White_Space})\p{White_Space}+$/u, '')
  const [, sign, digits] = /^([+-]?)(\d+(?:_\d+)*)(?:\.0+)?$/.exec(text) ?? []
  if (digits === undefined) return refuse(path, 'Input should be a valid integer, unable to parse string as an integer')
  const plain = digits.replaceAll('_', '').replace(/^0+(?=.)/, '')
  // The longest that Python reads.
  if (plain.length > 4300) return refuse(path, TOO_LONG)
  const number = BigInt(plain)
  return sign === '-' ? -number : number
}

const between = (least: bigint, most?: bigint): Kind => (value, path) => {
  const number = integer(value, path)
  if (number < least) refuse(path, `Input should be greater than or equal to ${least}`)
  if (most !== undefined && number > most) refuse(path, `Input should be less than or equal to ${most}`)
  return number
}

/** `1`, and what is equal to it in Python: `1.0` and `true`. */
const one: Kind = (value, path) => {
  if (value === 1n || value === 1 || value === true) return 1n
  return refuse(path, typeof value === 'bigint' && !isSmall(value) ? TOO_LONG : 'Input should be 1')
}

const NO = new Set(['0', 'off', 'f', 'false', 'n', 'no'])
const YES = new Set(['1', 'on', 't', 'true', 'y', 'yes'])

/** A yes or no, as pydantic takes one: also `1`, `0.0`, `"yes"` and `"Off"`. */
const boolean: Kind = (value, path) => {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    const word = value.toLowerCase()
    if (YES.has(word) || NO.has(word)) return YES.has(word)
    return refuse(path, 'Input should be a valid boolean, unable to interpret input')
  }
  const isNumber = typeof value === 'bigint' || (typeof value === 'number' && Number.isInteger(value))
  if (!isNumber || !isSmall(BigInt(value))) return refuse(path, 'Input should be a valid boolean')
  if (BigInt(value) === 0n) return false
  return BigInt(value) === 1n || refuse(path, 'Input should be a valid boolean, unable to interpret input')
}

const quoted = (words: readonly string[]): string => {
  const list = words.map((word) => `'${word}'`)
  return list.length === 1 ? list[0]! : `${list.slice(0, -1).join(', ')} or ${list.at(-1)!}`
}

const among = (words: readonly string[]): Kind => (value, path) =>
  words.includes(value as string) ? value : refuse(path, `Input should be ${quoted(words)}`)

/** One of the plain types, or one of the others: pydantic keeps the two apart, and says both. */
const scalarOr = (...more: string[]): Kind => (value, path) => {
  if ([...SCALARS, ...more].includes(value as string)) return value
  return all([SCALARS, more].map((words) => () =>
    refuse([...path, `literal[${words.map((word) => `'${word}'`).join(',')}]`], `Input should be ${quoted(words)}`)))
}
const SCALARS: readonly string[] = ['string', 'integer', 'number', 'boolean']

const plain: Kind = (value, path) => {
  if (value === null || typeof value !== 'object') return value
  return all(Object.entries({ str: 'string', int: 'integer', float: 'number', bool: 'boolean' }).map(([type, name]) => () =>
    refuse([...path, type], `Input should be a valid ${name}`)))
}

const orNull = (kind: Kind): Kind => (value, path) => (value === null ? null : kind(value, path))

const listOf = (kind: Kind): Kind => (value, path) => {
  if (!Array.isArray(value)) return refuse(path, 'Input should be a valid array')
  return all(value.map((item, i) => () => kind(item, [...path, String(i)])))
}

const mapOf = (kind: Kind): Kind => (value, path) => {
  if (!(value instanceof Map)) return refuse(path, 'Input should be an object')
  return new Map(all(Array.from(value, ([key, item]) => () => [key, kind(item, [...path, key])] as const)))
}

// ── The models ──────────────────────────────────────────────────────────────────────────────────────

interface Field {
  readonly kind: Kind
  /** Its value when it is left out; undefined when it must be there. A new list or map each time. */
  readonly preset?: (() => unknown) | undefined
  /** The name that Python's class has for it, which its reader takes too. */
  readonly pythonName?: string | undefined
}

/** One of Python's models. `T` is what it holds. */
class Model<T extends object> {
  readonly #fields: () => { readonly [K in keyof T]: Field }
  readonly #rules: (data: T) => void

  /** `rules` throws a `RangeError` for what no single field can say. */
  constructor(fields: () => { readonly [K in keyof T]: Field }, rules: (data: T) => void = () => {}) {
    this.#fields = fields
    this.#rules = rules
  }

  /** As the kind of a field. */
  readonly kind: Kind = (value, path) => this.check(value, path)

  check(value: Py, path: Path = []): T {
    if (!(value instanceof Map)) return refuse(path, 'Input should be an object')
    const known = new Set<string>()
    const fields = Object.entries<Field>(this.#fields()).map(([key, field]) => () => {
      const name = !value.has(key) && field.pythonName !== undefined && value.has(field.pythonName) ? field.pythonName : key
      known.add(name)
      if (value.has(name)) return [key, field.kind(value.get(name)!, [...path, name])]
      return [key, field.preset === undefined ? refuse([...path, key], 'Field required') : field.preset()]
    })
    const extra = function* (): Generator<() => never> {
      for (const key of value.keys()) if (!known.has(key)) yield () => refuse([...path, key], 'Extra inputs are not permitted')
    }
    const data = Object.fromEntries(all(function* () { yield* fields; yield* extra() }())) as T
    attempt(() => this.#rules(data), path)
    return data
  }

  /** The document of it, without the fields that are as if left out: `model_dump(exclude_defaults=True)`. */
  dump(data: T): PyDict {
    const out: PyDict = new Map()
    for (const [key, field] of Object.entries<Field>(this.#fields())) {
      const value = data[key as keyof T]
      if (field.preset === undefined || !pyEqual(value, field.preset())) out.set(key, dumped(value, key))
    }
    return out
  }
}

/** Makes a `RangeError` of `work` a refusal at this path. */
function attempt<T>(work: () => T, path: Path): T {
  try {
    return work()
  } catch (error) {
    return error instanceof RangeError ? refuse(path, error.message) : (() => { throw error })()
  }
}

/** How to write out the models in a field, by its name: no name has two meanings. */
const DUMPS: Readonly<Record<string, (data: never) => PyDict>> = {
  items: (item: ItemData) => ITEM.dump(item),
  args: (arg: ArgData) => ARG.dump(arg),
  moves: (move: MoveData) => MOVE.dump(move),
  fields: (field: FieldData) => FIELD.dump(field),
  output: (field: FieldData) => FIELD.dump(field),
  slices: (slice: SliceData) => SLICE.dump(slice),
  events: (event: EventData) => EVENT.dump(event),
  kits: (use: KitUseData) => KIT_USE.dump(use),
  plugins: (plugin: PluginData) => PLUGIN.dump(plugin),
}

function dumped(value: unknown, key: string): Py {
  if (Array.isArray(value)) return value.map((item) => dumped(item, key))
  if (value instanceof Map) return new Map(Array.from(value, ([name, item]) => [name, REACTION.dump(item as ReactionData)]))
  if (typeof value === 'object' && value !== null) return DUMPS[key]!(value as never)
  return value as Py
}

const need = (kind: Kind, pythonName?: string): Field => ({ kind, pythonName })
const maybe = <T>(kind: Kind, preset: T, pythonName?: string): Field => ({ kind, preset: () => preset, pythonName })
const words = listOf(string)
const list = (kind: Kind): Field => ({ kind: listOf(kind), preset: () => [] })
const text = maybe(string, '')
const no = maybe(boolean, false)

const IDENT = matching(/^[a-z][a-z0-9_]*$/)
const MOVE_ID = matching(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/)
const CLASS = among(Object.values(MoveClass))
const REACT = among(['silent', 'note', 'speak'])

const broken = (message: string): never => {
  throw new RangeError(message)
}
const hasTwice = (names: readonly string[]): boolean => new Set(names).size !== names.length

const ITEM = new Model<ItemData>(() => ({
  type: maybe(among(SCALARS), 'string'),
  enum: maybe(orNull(words), null),
}))

const ARG = new Model<ArgData>(() => ({
  name: need(IDENT),
  type: maybe(scalarOr('array'), 'string'),
  items: maybe(orNull(ITEM.kind), null),
  enum: maybe(orNull(words), null),
  optional: no,
  default: maybe(plain, null),
  doc: text,
}), (arg) => {
  const it = `argument ${pyRepr(arg.name)}`
  if (arg.items !== null && arg.type !== 'array') broken(`${it}: only an array has items`)
  if (arg.enum !== null && arg.type !== 'string') broken(`${it}: only a string takes an enum`)
  if (arg.default !== null && arg.optional) broken(`${it}: a default already makes it optional; drop 'optional'`)
})

const MOVE = new Model<MoveData>(() => ({
  id: need(MOVE_ID),
  verb: maybe(orNull(string), null),
  class: need(CLASS, 'cls'),
  args: list(ARG.kind),
  say: text,
  claims: list(string),
  objects: list(string),
  doc: text,
  notes: list(string),
}), (move) => {
  const it = `move ${pyRepr(move.id)}`
  const { length } = move.args
  if (hasTwice(move.args.map(({ name }) => name))) broken(`${it} names an argument twice`)
  if (move.verb !== null) {
    if (length > MAX_ARGS) broken(`${it} is a cue and takes ${length} arguments; a cue carries at most ${MAX_ARGS}`)
    if (move.args.some(({ type }) => type === 'array')) broken(`${it} is a cue; a cue's arguments are words`)
  } else if (length > MAX_TOOL_ARGS) broken(`${it} takes ${length} arguments; at most ${MAX_TOOL_ARGS}`)
  moveOf(move)
})

/** The move for a `Stage`. Throws for what breaks a rule of `Move`. */
export function moveOf({ id, verb, class: moveClass, args, say, claims, objects }: MoveData): Move {
  return new Move({ id, verb, class: moveClass, args: args.map(({ name }) => name), say, claims, objects })
}

const FIELD: Model<FieldData> = new Model<FieldData>(() => ({
  name: need(IDENT),
  type: maybe(scalarOr('array', 'object'), 'string'),
  items: maybe(orNull(ITEM.kind), null),
  fields: maybe(orNull(listOf(FIELD.kind)), null),
  enum: maybe(orNull(words), null),
  optional: no,
  private: no,
  doc: text,
}), (field) => {
  const it = `field ${pyRepr(field.name)}`
  const { type, items, fields } = field
  if (type === 'object' && (fields ?? []).length === 0) broken(`${it}: an object needs its fields`)
  if (fields !== null && type !== 'object' && type !== 'array') broken(`${it}: only an object or an array has fields`)
  if (fields !== null && items !== null) broken(`${it}: an array holds items or fields, not both`)
  if (items !== null && type !== 'array') broken(`${it}: only an array has items`)
  if (field.enum !== null && type !== 'string') broken(`${it}: only a string takes an enum`)
  if (hasTwice((fields ?? []).map(({ name }) => name))) broken(`${it} names a field twice`)
})

/** Whether a note may print it. */
export const isSayable = (field: Pick<FieldData, 'type' | 'private'>): boolean =>
  !field.private && field.type !== 'array' && field.type !== 'object'

const SLICE = new Model<SliceData>(() => ({
  id: need(IDENT),
  fields: need(listOf(FIELD.kind)),
  window: maybe(between(1n, 100n), BigInt(WINDOW)),
  doc: text,
}), ({ id, fields }) => {
  if (hasTwice(fields.map(({ name }) => name))) broken(`slice ${pyRepr(id)} names a field twice`)
})

const EVENT = new Model<EventData>(() => ({
  id: need(MOVE_ID),
  slice: need(string),
  op: maybe(among(['set', 'merge', 'clear']), 'merge'),
  note: text,
  react: maybe(REACT, 'note'),
  ask: text,
  doc: text,
}), ({ id, react, ask }) => {
  if (react === 'speak' && pyStrip(ask) === '') broken(`event ${pyRepr(id)} speaks: say what about, in 'ask'`)
  if (react !== 'speak' && ask !== '') broken(`event ${pyRepr(id)}: 'ask' is only for react 'speak'`)
})

const REACTION = new Model<ReactionData>(() => ({ react: need(REACT), ask: text }))

const KIT = new Model<KitData>(() => ({
  kit: need(one),
  id: need(IDENT),
  version: need(matching(/^\d+\.\d+\.\d+$/)),
  doc: text,
  moves: list(MOVE.kind),
  slices: list(SLICE.kind),
  events: list(EVENT.kind),
}), ({ id, moves }) => {
  const stray = moves.find((move) => !move.id.startsWith(`${id}.`))
  if (stray !== undefined) broken(`kit ${pyRepr(id)}: move ${pyRepr(stray.id)} must be named ${id}.…`)
})

const KIT_USE = new Model<KitUseData>(() => ({
  id: need(IDENT),
  major: need(between(1n)),
  moves: maybe(orNull(words), null),
  events: { kind: mapOf(REACTION.kind), preset: () => new Map() },
}))

const PLUGIN = new Model<PluginData>(() => ({
  name: need(MOVE_ID),
  major: need(between(1n)),
  side: need(among(['brain', 'page'])),
  class: need(CLASS, 'cls'),
  args: list(ARG.kind),
  output: list(FIELD.kind),
  egress: list(string),
  deadline_ms: need(between(1n)),
  pii: no,
  doc: text,
}), (plugin) => {
  const it = `plugin ${pyRepr(plugin.name)}`
  const { side } = plugin
  if (!PLUGIN_CLASSES[side].has(plugin.class)) {
    broken(`${it}: a ${side} plugin may be ${[...PLUGIN_CLASSES[side]].sort().join(', ')}, not ${plugin.class}`)
  }
  if (plugin.deadline_ms > PLUGIN_DEADLINES_MS[side]) {
    broken(`${it}: a ${side} plugin answers within ${PLUGIN_DEADLINES_MS[side]} ms, not ${plugin.deadline_ms}`)
  }
  // Python's `\d` takes the digits of every script.
  const wrong = plugin.egress.find((origin) => !/^https:\/\/[a-z0-9.-]+(:\p{Nd}+)?$/u.test(origin))
  if (wrong !== undefined) broken(`${it}: egress ${pyRepr(wrong)} must be an https origin, with no path`)
  if (side === 'brain' && plugin.egress.length > 0) {
    broken(`${it}: a brain plugin never reaches a customer's site; a read of the site runs on the page`)
  }
})

const placeholders = (template: string): string[] => Array.from(template.matchAll(/\{([a-z][a-z0-9_]*)\}/g), ([, name]) => name!)

const SPEC = new Model<SpecData>(() => ({
  $schema: maybe(orNull(string), null, 'schema_'),
  stage: need(one),
  id: need(IDENT),
  languages: list(string),
  kits: list(KIT_USE.kind),
  moves: list(MOVE.kind),
  slices: list(SLICE.kind),
  events: list(EVENT.kind),
  plugins: list(PLUGIN.kind),
}), (spec) => {
  new MoveSet(spec.moves.map(moveOf))
  if (hasTwice(spec.plugins.map(({ name }) => name))) broken('two plugins have one name')
  if (hasTwice(spec.slices.map(({ id }) => id))) broken('two slices have one id')
  if (hasTwice(spec.events.map(({ id }) => id))) broken('two events have one id')
  const slices = new Map(spec.slices.map((slice) => [slice.id, slice.fields.filter(isSayable).map(({ name }) => name)]))
  for (const { id, slice, note, ask } of spec.events) {
    const sayable = slices.get(slice)
    if (sayable === undefined) return broken(`event ${pyRepr(id)} changes slice ${pyRepr(slice)}, which is not declared`)
    const wrong = [...placeholders(note), ...placeholders(ask)].find((name) => name !== 'by' && !sayable.includes(name))
    if (wrong === undefined) continue
    const have = sayable.toSorted().join(', ') || 'none'
    broken(`event ${pyRepr(id)}: its note names {${wrong}}, which is not one of ${pyRepr(slice)}'s plain, public fields (${have})`)
  }
})

// ── Kits ────────────────────────────────────────────────────────────────────────────────────────────

/** A kit that comes with this SDK, or null when there is none with this id. */
export function readKit(id: string): KitData | null {
  // Only a name, so that no id leads out of the folder.
  if (!/^[a-z][a-z0-9_]*$/.test(id)) return null
  let text: string
  try {
    text = readFileSync(`${KITS_DIR}/${id}.json`, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  return reported(() => KIT.check(parseSpecText(text)))
}

const isFalsy = (value: Py | undefined): boolean =>
  value === undefined || value === null || value === false || value === '' || value === 0n || value === 0
  || (Array.isArray(value) && value.length === 0) || (value instanceof Map && value.size === 0)

/** Python's `list(value)`: also the keys of an object and the characters of a text. */
function itemsOf(value: Py | undefined, key: string): Py[] {
  if (value === undefined) return []
  if (Array.isArray(value)) return [...value]
  if (value instanceof Map) return [...value.keys()]
  return typeof value === 'string' ? [...value] : refuse([key], 'Input should be a valid array')
}

/**
 * The document with the moves, slices and events of the kits it names. A part that the document holds
 * already, as the kit has it, is the same part: a spec that was written out loads again. Another one with
 * its id is refused.
 */
function withKits(data: PyDict): PyDict {
  const uses = data.get('kits')
  if (isFalsy(uses)) return data
  const lists = { moves: itemsOf(data.get('moves'), 'moves'), slices: itemsOf(data.get('slices'), 'slices'), events: itemsOf(data.get('events'), 'events') }
  itemsOf(uses, 'kits').forEach((raw, i) => {
    const path = ['kits', String(i)]
    const use = KIT_USE.check(raw, path)
    const it = `kit ${pyRepr(use.id)}`
    const kit = readKit(use.id) ?? refuse([], `no ${it}`)
    if (BigInt(kit.version.split('.')[0]!) !== use.major) refuse([], `${it} is version ${kit.version}; the spec wants ${use.major}.x`)
    const lacks = (what: string, wanted: Iterable<string>, parts: readonly { readonly id: string }[]): void => {
      const known = new Set(parts.map(({ id }) => id))
      const missing = [...new Set(wanted)].filter((id) => !known.has(id)).sort(byCodePoint)
      if (missing.length > 0) refuse([], `${it} has no ${what} ${missing.join(', ')}`)
    }
    lacks('move', use.moves ?? [], kit.moves)
    lacks('event', use.events.keys(), kit.events)

    const take = <T extends { readonly id: string }>(key: keyof typeof lists, model: Model<T>, part: T): void => {
      let isThere = false
      lists[key].forEach((mine, at) => {
        if (!(mine instanceof Map) || mine.get('id') !== part.id) return
        isThere = true
        if (!pyEqual(model.check(mine, [key, String(at)]), part)) {
          refuse([], `${pyRepr(part.id)} is ${it}'s; the spec declares it otherwise`)
        }
      })
      if (!isThere) lists[key].push(model.dump(part))
    }
    for (const move of kit.moves) if (use.moves?.includes(move.id) ?? true) take('moves', MOVE, move)
    for (const slice of kit.slices) take('slices', SLICE, slice)
    for (const event of kit.events) {
      const choice = use.events.get(event.id)
      const chosen = choice === undefined ? event : EVENT.check(new Map([...EVENT.dump(event), ...Object.entries(choice)]), [...path, 'events', event.id])
      take('events', EVENT, chosen)
    }
  })
  return new Map([...data, ...Object.entries(lists)])
}

/** Checks a whole document. Throws a `RangeError` with a line for each problem. */
export function checkSpecDocument(document: Py): SpecData {
  return reported(() => SPEC.check(document instanceof Map ? withKits(document) : document))
}

function reported<T>(work: () => T): T {
  try {
    return work()
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    throw new RangeError(error.problems.map(({ path, message }) => (path.length === 0 ? message : `${path.join('.')}: ${message}`)).join('\n'))
  }
}

/** The document of a checked spec, with its kits merged in and without what is as if left out. */
export const dumpSpec = (data: SpecData): PyDict => SPEC.dump(data)
