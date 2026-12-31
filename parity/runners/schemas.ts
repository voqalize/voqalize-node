/**
 * Layer 6: what each model API is told about a tool's input. One tool per case, "show", with the input that
 * Python's model of the same name has (`parity/python/field_tags.py`), written in zod as a developer would.
 * Writes `parity/results/schemas.json`. The judge compares, this file never does.
 *
 *     node parity/runners/schemas.ts [--case NAME]... [--out FILE] [--show]
 *
 * WHERE ZOD HAS NO WORD OF ITS OWN, its `meta` says it, as zod's documentation advises: that a choice of
 * numbers is one of whole numbers, and how many fields a record may have (beside the check itself). A default
 * that is made anew each time is not told to the model in Python, so here it is made after the check. zod
 * then leaves out a `default` around it, which may be a value after the change; `prefault` is one before it.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import { declarationOf } from '../../src/gemini/declare.ts'
import type { Schema } from '../../src/index.ts'
import { requestFor } from '../../src/openai/request.ts'
import { tool, ToolChoice, type Tool } from '../../src/voice/index.ts'
import { RESULTS_DIR } from './bench.ts'
import { compareCodePoints } from './lossless.ts'
import { loadSdk } from './scripted/sdk.ts'

// ─── The inputs ───────────────────────────────────────────────────────────────

const Tone = z.enum(['soft', 'firm'])
const Level = z.literal([1, 2]).meta({ type: 'integer' })
const Ratio = z.literal([0.5, 2])
const strings = z.array(z.string())
const integers = z.array(z.int())
const dict = <Value extends z.ZodType>(value: Value) => z.record(z.string(), value)
/** pydantic's `default_factory`. */
const made = <Of extends z.ZodType>(of: Of, make: () => z.output<Of>) => of.optional().transform((value) => value ?? make())

const Leaf = z
  .object({ x: z.int().gte(1).default(1).describe('How many.'), tone: Tone.default('soft'), tags: made(strings, () => []) })
  .describe('A leaf.')
const total = <Of extends { v: number }>(of: Of) => ({ ...of, total: of.v * 2 })
const deep = { z: { y: 1, b: 2 }, a: {} }

/** By the name of Python's model. An `Action` and an `AppEvent` take no other fields: `strictObject`. */
export const INPUTS: Readonly<Record<string, Schema>> = {
  DefStr: z.object({ v: z.string().default('other') }),
  DefStrQuoted: z.object({ v: z.string().default('say "hi", \u0939\u093f 5') }),
  DefInt: z.object({ v: z.int().default(3) }),
  DefFloat: z.object({ v: z.number().default(0.5) }),
  DefFloatInt: z.object({ v: z.number().default(1) }),
  DefFloatWhole: z.object({ v: z.number().default(1.0) }),
  DefBool: z.object({ v: z.boolean().default(true) }),
  DefNone: z.object({ v: z.string().nullable().default(null) }),
  DefOptStr: z.object({ v: z.string().nullable().default('x') }),
  DefOptInt: z.object({ v: z.int().nullable().default(7) }),
  DefList: z.object({ v: strings.default([]) }),
  DefListFull: z.object({ v: integers.default([1, 2]) }),
  DefListNone: z.object({ v: strings.nullable().default(null) }),
  DefDict: z.object({ v: dict(z.int()).default({ a: 1 }) }),
  FacList: z.object({ v: made(strings, () => []) }),
  FacListFull: z.object({ v: made(strings, () => ['a']) }),
  FacDict: z.object({ v: made(dict(z.int()), () => ({})) }),
  FacStr: z.object({ v: made(z.string(), () => 'made') }),
  ReqLit: z.object({ v: Tone }),
  ReqOptLit: z.object({ v: Tone.nullable() }),
  DefLit: z.object({ v: Tone.default('firm') }),
  DefLitNone: z.object({ v: Tone.nullable().default(null) }),
  DefLitOpt: z.object({ v: Tone.nullable().default('soft') }),
  DefLitInt: z.object({ v: Level.default(2) }),
  OneLit: z.object({ v: z.literal('one') }),
  ListLit: z.object({ v: z.array(Tone).describe('Each tone.') }),
  ListLitNone: z.object({ v: z.array(Tone).nullable().default(null) }),
  DictLit: z.object({ v: dict(Tone) }),
  DescLit: z.object({ v: Tone.nullable().default(null).describe('Which tone.') }),
  IntGeLe: z.object({ v: z.int().gte(1).lte(20).default(1) }),
  IntGtLt: z.object({ v: z.int().gt(1).lt(3) }),
  IntOptGe: z.object({ v: z.int().gte(1).lte(5).nullable().default(null) }),
  IntReqOpt: z.object({ v: z.int().gte(1).nullable() }),
  IntBadDef: z.object({ v: z.int().gte(1).default(0) }),
  FloatGeLe: z.object({ v: z.number().gte(0.5).lte(2) }),
  FloatGtLt: z.object({ v: z.number().gt(0).lt(2.5) }),
  StrLen: z.object({ v: z.string().min(1).max(3) }),
  StrOptLen: z.object({ v: z.string().max(3).nullable().default(null) }),
  ListLen: z.object({ v: integers.min(1).max(2) }),
  ListOptLen: z.object({ v: integers.min(1).nullable().default(null) }),
  FacListLen: z.object({ v: made(integers.max(2), () => []) }),
  DictLen: z.object({
    v: dict(z.int()).refine((v) => Object.keys(v).length === 1).meta({ minProperties: 1, maxProperties: 1 }),
  }),
  UintLen: z.object({ v: z.int().gte(2).lt(20).default(3) }),
  MsLen: z.object({ v: z.int().gte(2).lt(20).default(5) }),
  KeyLit: z.object({ v: z.partialRecord(Tone, z.int()) }),
  KeyLitOne: z.object({ v: z.partialRecord(z.literal('one'), z.unknown()) }),
  KeyLitInt: z.object({ v: z.partialRecord(Level, z.int()) }),
  DefDeep: z.object({ v: dict(dict(z.int())).default(deep) }),
  DefObjects: z.object({ v: z.array(dict(dict(z.int()))).default([deep]) }),
  Nested: z.object({ v: Leaf }),
  NestedNone: z.object({ v: Leaf.nullable().prefault(null).describe('Maybe a leaf.') }),
  NestedFac: z.object({ v: made(Leaf, () => Leaf.parse({})) }),
  NestedList: z.object({ v: z.array(Leaf).min(1) }),
  Computed: z.object({ v: z.int().default(2) }).transform(total),
  ComputedAct: z.strictObject({ v: z.int().default(2) }).transform(total),
  Empty: z.object({}),
  EmptyDoc: z.object({}).describe('Nothing to say.'),
  EmptyAct: z.strictObject({}).describe('End it.'),
  Described: z.object({ v: z.string().nullable().default(null).describe('One of: a, b.') }),
  Act: z.strictObject({ v: Tone.default('firm'), n: z.int().gte(1).default(1), note: z.string().nullable().default(null) }),
  LeafEvent: z.strictObject({
    v: z.int().gte(1).lte(9).default(3),
    leaf: made(Leaf, () => Leaf.parse({})),
    leaves: made(z.array(Leaf), () => []),
  }),
  PlainEvent: z.strictObject({
    v: z.int().gte(1).lte(9).default(3),
    note: z.string().max(2).nullable().default(null),
    path: made(strings.max(2), () => []),
  }),
  TabEvent: z.strictObject({
    v: Tone,
    other: Tone.nullable().default(null),
    level: Level.default(1),
    tones: made(z.array(Tone), () => []),
  }),
  LevelEvent: z.strictObject({ v: Level }),
  LevelsEvent: z.strictObject({ v: z.array(Level).nullable().default(null) }),
  RatioEvent: z.strictObject({ v: Ratio }),
  KeyEvent: z.strictObject({ v: z.partialRecord(Level, z.int()) }),
  KeyToneEvent: z.strictObject({ v: z.partialRecord(Tone, z.int()) }),
}

// ─── What is declared ─────────────────────────────────────────────────────────

/** Python's `async def show(args: Model) -> str`. */
export const show = (input: Schema): Tool =>
  tool({ name: 'show', description: 'Show.', input, output: z.string(), run: () => 'shown' })

const openai = (made: Tool): object => {
  const { name, description, parameters } = requestFor([made], ToolChoice.AUTO).declared[0]!
  return { name, description, parameters }
}
const gemini = (tool: Tool): object => declarationOf(tool)

/** A declaration, or the text of CONTRACT.md for one that could not be made. */
function declared(input: Schema, declare: (tool: Tool) => object): object | string {
  try {
    return declare(show(input))
  } catch (error) {
    return `[runner] ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`
  }
}

export interface SchemaCase { name: string; openai: object | string; gemini: object | string }

export const schemaCases = (names: readonly string[] = Object.keys(INPUTS), inputs = INPUTS): SchemaCase[] =>
  names.toSorted(compareCodePoints).map((name) => {
    const input = inputs[name]
    if (input === undefined) throw new Error(`no such case: ${name}`)
    return { name, openai: declared(input, openai), gemini: declared(input, gemini) }
  })

// ─── The command ──────────────────────────────────────────────────────────────

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { case: { type: 'string', multiple: true }, out: { type: 'string' }, show: { type: 'boolean' } },
  })
  const only = values.case
  if (only !== undefined && values.out === undefined && values.show !== true) {
    throw new Error('--case needs --show or --out: parity/results/schemas.json always holds every case')
  }
  const cases = schemaCases(only)
  const { source } = await loadSdk()
  const text = `${JSON.stringify({ source, cases }, null, 2)}\n`
  if (values.show === true) process.stdout.write(text)
  const out = values.out ?? (only === undefined ? join(RESULTS_DIR, 'schemas.json') : undefined)
  if (out !== undefined) {
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, text)
  }
  const troubles = cases.filter((c) => typeof c.openai === 'string' || typeof c.gemini === 'string').length
  process.stderr.write(`schemas: ran ${cases.length} cases, ${troubles} with trouble\n`)
  return troubles === 0 ? 0 : 1
}

if (import.meta.main) process.exit(await main())
