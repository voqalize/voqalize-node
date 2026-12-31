import { isListed, isObject, mustBe } from '../internal/must-be.ts'
import { log } from '../internal/logger.ts'
import { formatMap } from '../internal/py-format.ts'
import { pyRepr, pyStr } from '../internal/py-repr.ts'
import { errorMessage } from '../internal/safe-text.ts'
import type { By, StageEvent } from './messages.ts'
import { pyEqual } from './py-equal.ts'
import type { FieldSpec, Scalar, SliceSpec, StageSpec } from './spec.ts'

/** What one event changed in the mirror. */
export interface Folded {
  /** Says what this is, among what `Stage.handle` returns. */
  readonly type: 'folded'
  /** The slice that the event is about. */
  readonly slice: string
  /** How many events have changed that slice. */
  readonly version: number
  /** The line for the model, for `appendNote`, or null when there is nothing to say or it is over a limit, see `EventSpec.note`. */
  readonly note: string | null
  /** Whether the slice is different now. */
  readonly changed: boolean
  /** What the agent should say about it of its own accord, as an instruction for the model, or null. */
  readonly ask: string | null
}

type Data = Readonly<Record<string, unknown>>

const WHO: Readonly<Record<By, string>> = { visitor: 'The visitor', agent: 'You' }

const isData = (value: unknown): value is Data => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Whether it is a plain value of this type. JavaScript cannot tell 2.0 from 2, so both are integers. */
function isPlain(type: Scalar, value: unknown): boolean {
  if (type === 'integer') return Number.isInteger(value)
  return typeof value === type
}

/**
 * Only the fields that the spec declares and that are not private, the nested ones too, each of the type it
 * declares. What has another shape is dropped, whatever it holds.
 */
/** A whole number has no sign at zero: of the JSON text `-0` Python makes 0. */
const plain = (type: Scalar, value: unknown): unknown => (type === 'integer' && value === 0 ? 0 : value)

function keep(fields: readonly FieldSpec[], data: Data): Data {
  const out: [string, unknown][] = []
  for (const field of fields) {
    // The page chooses the names: only its own fields count, not what every object has.
    if (field.private || !Object.hasOwn(data, field.name)) continue
    const value = data[field.name]
    if (value === null || value === undefined) {
      if (field.optional) out.push([field.name, null])
    } else if (field.type === 'object') {
      if (field.fields !== null && isData(value)) out.push([field.name, keep(field.fields, value)])
    } else if (field.type === 'array') {
      if (Array.isArray(value)) out.push([field.name, keepItems(field, value)])
    } else if (isPlain(field.type, value)) out.push([field.name, plain(field.type, value)])
  }
  return Object.fromEntries(out)
}

function keepItems({ fields, items }: FieldSpec, value: readonly unknown[]): unknown[] {
  if (fields !== null) return value.filter(isData).map((item) => keep(fields, item))
  const type = items?.type ?? 'string'
  return value.filter((item) => isPlain(type, item)).map((item) => plain(type, item))
}

/** A value as the model reads it. */
function say(value: unknown): string {
  if (typeof value === 'boolean') return value ? 'yes' : 'no'
  return value === null ? 'none' : pyStr(value)
}

function render(fields: readonly FieldSpec[], data: Data, window: number, indent: string): string[] {
  const lines: string[] = []
  for (const { name, fields: inner } of fields) {
    if (!Object.hasOwn(data, name)) continue
    const value = data[name]
    if (Array.isArray(value)) {
      lines.push(`${indent}${name} (${value.length}):`)
      for (const item of value.slice(0, window)) {
        lines.push(`${indent}  - ${inner !== null && isData(item) ? entry(inner, item) : say(item)}`)
      }
      if (value.length > window) lines.push(`${indent}  … and ${value.length - window} more`)
    } else if (inner !== null && isData(value)) {
      lines.push(`${indent}${name}:`, ...render(inner, value, window, `${indent}  `))
    } else lines.push(`${indent}${name}: ${say(value)}`)
  }
  return lines
}

/** One entry of a list on one line: its plain values. */
const entry = (fields: readonly FieldSpec[], item: Data): string =>
  fields
    .filter(({ name }) => Object.hasOwn(item, name) && (typeof item[name] !== 'object' || item[name] === null))
    .map(({ name }) => `${name}: ${say(item[name])}`)
    .join('; ')

/** Letters that have a capital in JavaScript, but none in the Unicode 15.0 of Python 3.12. */
const NO_CAPITAL = /[\u019b\u0264\u1c8a\ua7cd\ua7cf\ua7d3\ua7d5\ua7db\u{10d70}-\u{10d85}\u{16ebb}-\u{16ed3}]/u

/** The text with a capital first letter, which may be two: Python's `text[:1].upper() + text[1:]`. */
export function capitalized(text: string): string {
  const [first = ''] = text
  return NO_CAPITAL.test(first) ? text : first.toUpperCase() + text.slice(first.length)
}

/**
 * What the page shows, as far as its events told. The model gets one short line for each event, and
 * reads the rest when it needs it, through a tool of yours that returns `mirror.read('cart')`.
 */
export class Mirror {
  readonly #spec: StageSpec
  readonly #slices: ReadonlyMap<string, SliceSpec>
  readonly #values = new Map<string, Data>()
  readonly #versions: Map<string, number>

  constructor(spec: StageSpec) {
    mustBe(isObject(spec) && isListed(spec.slices), 'Mirror: the spec', 'one that loadSpec gave')
    this.#spec = spec
    this.#slices = new Map(spec.slices.map((slice) => [slice.id, slice]))
    this.#versions = new Map(spec.slices.map(({ id }) => [id, 0]))
  }

  /** The ids of the slices. */
  get slices(): readonly string[] {
    return [...this.#slices.keys()]
  }

  /** How many events have changed this slice, or undefined when there is no such slice. */
  version(slice: string): number | undefined {
    return this.#versions.get(slice)
  }

  /** The slice as the page last told it, or undefined when it has not. */
  value(slice: string): Readonly<Record<string, unknown>> | undefined {
    return this.#values.get(slice)
  }

  /** Takes in one event. Null when the spec does not have it. `Stage.handle` does this for you. */
  fold(event: StageEvent): Folded | null {
    const { name, by } = event
    const spec = this.#spec.event(name)
    if (spec === undefined) {
      // The page chose the name.
      log.warning('stage: no such event in the spec; ignored')
      log.debug(`stage: no event ${pyRepr(name)} in the spec; ignored`)
      return null
    }
    const { id, fields } = this.#slices.get(spec.slice)!
    const kept = keep(fields, event.data)
    const before = this.#values.get(id)
    const after = spec.op === 'set' ? kept : spec.op === 'merge' ? { ...before, ...kept } : {}
    const versionBefore = this.#versions.get(id)!
    if (before !== undefined && pyEqual(after, before)) {
      log.info(`stage: ${name} by ${by} -> ${id} unchanged`)
      return { type: 'folded', slice: id, version: versionBefore, note: null, changed: false, ask: null }
    }
    const version = versionBefore + 1
    this.#values.set(id, after)
    this.#versions.set(id, version)
    const values = new Map(Object.entries(after).map(([key, value]) => [key, say(value)]))
    values.set('by', WHO[by])
    const write = (what: string, template: string): string | null => {
      try {
        const text = formatMap(template, values)
        return what === 'note' ? `[${capitalized(text)}]` : text
      } catch (error) {
        // The event counts all the same (issue 309). The reason holds no value of the page's.
        log.error(`stage: ${name}: its ${what} cannot be written: ${errorMessage(error)}`)
        return null
      }
    }
    const note = spec.note !== '' && spec.react !== 'silent' ? write('note', spec.note) : null
    const ask = spec.react === 'speak' && by === 'visitor' ? write('ask', spec.ask) : null
    log.info(`stage: ${name} by ${by} -> ${id} v${version}`)
    return { type: 'folded', slice: id, version, note, changed: true, ask }
  }

  /** The slice in plain lines, for the model to read. */
  read(slice: string): string {
    const spec = this.#slices.get(slice)
    if (spec === undefined) return `There is no ${pyRepr(slice)} to read; there are: ${this.slices.join(', ')}.`
    const value = this.#values.get(slice)
    if (value === undefined) return `Nothing is known yet about the ${slice}: the page has not reported it.`
    const lines = render(spec.fields, value, spec.window, '')
    if (lines.length === 0) return `The ${slice} is empty.`
    return [`The ${slice}, as the page last reported it (version ${this.#versions.get(slice)}):`, ...lines].join('\n')
  }
}
