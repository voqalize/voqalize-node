/** `AppEvents.parse` against what Python's makes of the same 3,000 messages. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { z } from 'zod'
import { REPO_ROOT } from '../parity/runners/bench.ts'
import { AppEvents, defineEvent, RTVIType } from '../src/index.ts'
import { JsonNumber, JsonObject, parseJson, type Json } from '../parity/runners/lossless.ts'
import { readJson } from '../src/wire/json.ts'
import { captureLogs } from './support/session.ts'

// The models of parity/python/app_events_gen.py, which writes the file. It has not run when the file is missing.
const Inner = z.object({ x: z.int() })
const event = <T extends z.ZodType>(name: string, v: T) => defineEvent(name, z.object({ v }))
const EVENTS = new AppEvents(
  event('e_str', z.string()),
  event('e_int', z.int()),
  event('e_float', z.number()),
  event('e_bool', z.boolean()),
  event('e_optreq', z.int().nullable()),
  event('e_def', z.int().default(0)),
  event('e_defnone', z.string().nullable().default(null)),
  event('e_list', z.array(z.int())),
  event('e_dict', z.record(z.string(), z.int())),
  event('e_nested', Inner),
  event('e_nestedf', z.strictObject({ x: z.int() })),
  event('e_nestedl', z.array(Inner)),
  event('e_pair', z.tuple([z.int(), z.int()])),
  event('e_listf', z.array(z.number())),
  event('e_any', z.unknown()),
  event('e_id', z.union([z.string(), z.number()])),
  event('e_free', z.record(z.string(), z.unknown())),
  defineEvent('e_two', z.object({ item_id: z.string(), quantity: z.int() })),
)
const parse = (text: string) => EVENTS.parse({ type: RTVIType.UI_EVENT, data: readJson(text), id: null })

let logs: ReturnType<typeof captureLogs>
beforeAll(() => void (logs = captureLogs()))
afterAll(() => logs.stop())

/** The numbers in a value, as Python wrote them. */
function numbersIn(json: Json): string[] {
  if (json instanceof JsonNumber) return [json.source]
  if (Array.isArray(json)) return json.flatMap(numbersIn)
  return json instanceof JsonObject ? json.entries.flatMap(([, value]) => numbersIn(value)) : []
}
/** Whether it is whole and past what JavaScript counts exactly. */
const isPast = (source: string): boolean => Number.isInteger(Number(source)) && !Number.isSafeInteger(Number(source))

const exactly = (python: string, node: number): boolean =>
  Object.is(Number(python), node) && (!/^-?\d+$/.test(python) || BigInt(python) === BigInt(node))
const butForTheSignOfZero = (python: string, node: number): boolean => exactly(python, node) || (Number(python) === 0 && node === 0)

/** Whether Node has Python's value: the same fields in the same order, and numbers by `equal`. */
function same(python: Json, node: unknown, equal: (python: string, node: number) => boolean): boolean {
  if (python instanceof JsonNumber) return typeof node === 'number' && equal(python.source, node)
  if (Array.isArray(python)) {
    return Array.isArray(node) && node.length === python.length && python.every((item, i) => same(item, node[i], equal))
  }
  if (!(python instanceof JsonObject)) return python === node
  if (typeof node !== 'object' || node === null || Array.isArray(node)) return false
  const [ours, theirs] = [Object.entries(node), python.entries]
  // JavaScript moves a key that is a number to the front; the reader of an event looks fields up by name.
  return ours.length === theirs.length && theirs.every(([key, value]) => Object.hasOwn(node, key) && same(value, (node as Record<string, unknown>)[key], equal))
}

/** Why Node's answer is not Python's: one of the causes that are counted below, or what happened. */
function causeOf(lax: Json, strict: Json, node: unknown): string {
  if (same(lax, node, exactly)) return 'none'
  if (node !== null) return same(lax, node, butForTheSignOfZero) ? 'a whole -0 stays -0' : 'another value'
  const numbers = numbersIn(lax)
  if (numbers.some((source) => !Number.isFinite(Number(source)))) return 'NaN and the infinities are refused'
  if (numbers.some(isPast)) return 'a whole number past 2^53 is refused'
  return strict === null ? 'the schema is followed strictly' : 'refused, though strict Python takes it'
}

test('every message gives what Python gives, except for the causes that are known, as often as is known', () => {
  const file = parseJson(readFileSync(join(REPO_ROOT, 'parity', 'generated', 'app_events', 'parse.json'), 'utf8')) as JsonObject[]
  const causes: Record<string, number> = {}
  const samples: Record<string, string> = {}
  let wholeFloats = 0
  for (const row of file) {
    const [data, lax, strict] = [row.get('data') as string, row.get('lax')!, row.get('strict')!]
    const node = parse(data)
    const cause = causeOf(lax, strict, node)
    causes[cause] = (causes[cause] ?? 0) + 1
    samples[cause] ??= data
    if (cause === 'none' && node !== null && strict === null) {
      expect(data).toMatch(/\d\.0|\de\d/)
      wholeFloats++
    }
  }
  // The first message of each cause is shown when a count is not the one here.
  expect(causes, JSON.stringify(samples, null, 2)).toEqual({
    'none': 2838,
    // Approved: "5" is not 5 (`AppEvents.parse` in parity/surface.yaml).
    'the schema is followed strictly': 93,
    // Approved by the owner on 2026-12-30: doc/progress.md, "Numbers and odd inputs".
    'a whole number past 2^53 is refused': 24,
    'NaN and the infinities are refused': 14,
    'a whole -0 stays -0': 105,
  })
  // Written 2.0 for a whole number. Python's parser takes it as Node does; only a strict one would not.
  expect(wholeFloats).toBe(236)
})
