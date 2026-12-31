/**
 * The objects behind the interfaces of `spec.ts`. `loadSpec` and `loadKit` check the document first and make
 * these from it. All of them are frozen, as Python's are. Not exported.
 */
import { createHash } from 'node:crypto'
import { MoveSet, type Move } from './moves.ts'
import type { MoveClass } from './policy.ts'
import { toDocument, writePy, type PyDict } from './spec-json.ts'
import {
  dumpSpec,
  isSayable,
  moveOf,
  type ArgData,
  type EventData,
  type FieldData,
  type ItemData,
  type KitData,
  type KitUseData,
  type MoveData,
  type PluginData,
  type PluginSide,
  type SliceData,
  type SpecData,
} from './spec-rules.ts'
import type {
  ArgSpec,
  EventSpec,
  FieldSpec,
  ItemSpec,
  KitSpec,
  KitUse,
  MoveSpec,
  PluginSpec,
  Reaction,
  Scalar,
  SliceSpec,
  StageSpec,
  Value,
} from './spec.ts'

const { freeze } = Object
const frozen = <T, U>(items: readonly T[], make: (item: T) => U): readonly U[] => freeze(items.map(make))
const texts = (items: readonly string[]): readonly string[] => freeze([...items])
const textsOrNull = (items: readonly string[] | null): readonly string[] | null => (items === null ? null : texts(items))
const itemsOf = (items: ItemData | null): ItemSpec | null =>
  items === null ? null : freeze({ type: items.type, enum: textsOrNull(items.enum) })

export class ArgSpecModel implements ArgSpec {
  readonly name: string
  readonly type: Scalar | 'array'
  readonly items: ItemSpec | null
  readonly enum: readonly string[] | null
  readonly optional: boolean
  readonly default: Value
  readonly doc: string

  constructor(data: ArgData) {
    this.name = data.name
    this.type = data.type
    this.items = itemsOf(data.items)
    this.enum = textsOrNull(data.enum)
    this.optional = data.optional
    this.default = typeof data.default === 'bigint' ? Number(data.default) : data.default
    this.doc = data.doc
    freeze(this)
  }

  get required(): boolean {
    return !this.optional && this.default === null
  }
}

export class FieldSpecModel implements FieldSpec {
  readonly name: string
  readonly type: Scalar | 'array' | 'object'
  readonly items: ItemSpec | null
  readonly fields: readonly FieldSpec[] | null
  readonly enum: readonly string[] | null
  readonly optional: boolean
  readonly private: boolean
  readonly doc: string

  constructor(data: FieldData) {
    this.name = data.name
    this.type = data.type
    this.items = itemsOf(data.items)
    this.fields = data.fields === null ? null : frozen(data.fields, (field) => new FieldSpecModel(field))
    this.enum = textsOrNull(data.enum)
    this.optional = data.optional
    this.private = data.private
    this.doc = data.doc
    freeze(this)
  }

  get sayable(): boolean {
    return isSayable(this)
  }
}

export class MoveSpecModel implements MoveSpec {
  readonly id: string
  readonly verb: string | null
  readonly class: MoveClass
  readonly args: readonly ArgSpec[]
  readonly say: string
  readonly claims: readonly string[]
  readonly objects: readonly string[]
  readonly doc: string
  readonly notes: readonly string[]
  readonly #data: MoveData

  constructor(data: MoveData) {
    this.id = data.id
    this.verb = data.verb
    this.class = data.class
    this.args = frozen(data.args, (arg) => new ArgSpecModel(arg))
    this.say = data.say
    this.claims = texts(data.claims)
    this.objects = texts(data.objects)
    this.doc = data.doc
    this.notes = texts(data.notes)
    this.#data = data
    freeze(this)
  }

  move(): Move {
    return moveOf(this.#data)
  }
}

const sliceOf = ({ id, fields, window, doc }: SliceData): SliceSpec =>
  freeze({ id, fields: frozen(fields, (field) => new FieldSpecModel(field)), window: Number(window), doc })

const eventOf = (data: EventData): EventSpec => freeze({ ...data })

const kitUseOf = ({ id, major, moves, events }: KitUseData): KitUse =>
  freeze({
    id,
    major: Number(major),
    moves: textsOrNull(moves),
    events: freeze(Object.fromEntries(Array.from(events, ([name, choice]): [string, Reaction] => [name, freeze({ ...choice })]))),
  })

/** Its field names are the SDK's; `deadlineMs` is `deadline_ms` in the document. */
const pluginOf = (data: PluginData): PluginSpec =>
  freeze({
    name: data.name,
    major: Number(data.major),
    side: data.side satisfies PluginSide,
    class: data.class,
    args: frozen(data.args, (arg) => new ArgSpecModel(arg)),
    output: frozen(data.output, (field) => new FieldSpecModel(field)),
    egress: texts(data.egress),
    deadlineMs: Number(data.deadline_ms),
    pii: data.pii,
    doc: data.doc,
  })

export const kitOf = (data: KitData): KitSpec =>
  freeze({
    kit: 1,
    id: data.id,
    version: data.version,
    doc: data.doc,
    moves: frozen(data.moves, (move) => new MoveSpecModel(move)),
    slices: frozen(data.slices, sliceOf),
    events: frozen(data.events, eventOf),
  })

export class StageSpecModel implements StageSpec {
  readonly $schema: string | null
  readonly stage = 1
  readonly id: string
  readonly languages: readonly string[]
  readonly kits: readonly KitUse[]
  readonly moves: readonly MoveSpec[]
  readonly slices: readonly SliceSpec[]
  readonly events: readonly EventSpec[]
  readonly plugins: readonly PluginSpec[]
  readonly #document: PyDict

  constructor(data: SpecData) {
    this.$schema = data.$schema
    this.id = data.id
    this.languages = texts(data.languages)
    this.kits = frozen(data.kits, kitUseOf)
    this.moves = frozen(data.moves, (move) => new MoveSpecModel(move))
    this.slices = frozen(data.slices, sliceOf)
    this.events = frozen(data.events, eventOf)
    this.plugins = frozen(data.plugins, pluginOf)
    this.#document = dumpSpec(data)
    freeze(this)
  }

  get(id: string): MoveSpec | undefined {
    return this.moves.find((move) => move.id === id)
  }

  slice(id: string): SliceSpec | undefined {
    return this.slices.find((slice) => slice.id === id)
  }

  event(id: string): EventSpec | undefined {
    return this.events.find((event) => event.id === id)
  }

  moveSet(): MoveSet {
    return new MoveSet(this.moves.map((move) => move.move()))
  }

  promptLines(): readonly string[] {
    return this.moves.filter(({ verb, say }) => verb !== null && say !== '').map(({ say }) => say)
  }

  canonical(): string {
    return writePy(new Map([...this.#document].filter(([key]) => key !== '$schema')), 'canonical')
  }

  get sha256(): string {
    return createHash('sha256').update(this.canonical()).digest('hex')
  }

  /** For `JSON.stringify`: a document that `loadSpec` takes, as Python's `model_dump_json` gives one. */
  toJSON(): unknown {
    return toDocument(this.#document)
  }
}
