/** Which arguments a tool takes, next to Python's tools (`parity/python/tool_args.py`). */
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { z } from 'zod'
import type { Schema } from '../../src/index.ts'
import { generatedPath } from '../../parity/runners/bench.ts'
import { tool } from '../../src/voice/index.ts'

interface Case { model: string; args: string; ran: boolean; strict: boolean; read?: string }
const cases = JSON.parse(readFileSync(generatedPath('tool_args.json'), 'utf8')) as Case[]

const v = <Of extends z.ZodType>(of: Of) => z.object({ v: of })
const INPUTS: Record<string, Schema> = {
  TStr: v(z.string()), TInt: v(z.int()), TFloat: v(z.number()), TBool: v(z.boolean()), TOpt: v(z.int().nullable()),
  TDef: v(z.int().default(0)), TDefNone: v(z.string().nullable().default(null)), TList: v(z.array(z.int())),
  TDict: v(z.record(z.string(), z.int())), TNested: v(z.object({ x: z.int() })), TNestedA: v(z.strictObject({ x: z.int() })),
  TLit: v(z.enum(['soft', 'firm'])), TLitInt: v(z.literal([1, 2])), TTwo: z.object({ item_id: z.string(), quantity: z.int() }),
  TAct: z.strictObject({ v: z.int() }),
}

/** A number that JavaScript reads as a whole one, or that `z.int()` refuses because it cannot hold it exactly. */
const OTHER_NUMBERS = /: (-?\d+\.0|1e3|1e20|9223372036854775807)\}$/

test.each(Object.entries(INPUTS))('%s takes what Python takes when it does not guess', async (model, input) => {
  const mine = cases.filter((c) => c.model === model)
  expect(mine).toHaveLength(54)
  const wrong: unknown[] = []
  for (const { args, ran, strict, read } of mine) {
    let got: unknown
    const reading = tool({ name: 'echo', description: '', input, run: (value) => { got = value } })
    const reason = await reading.call(JSON.parse(args), { signal: new AbortController().signal }).then(() => null, (error: Error) => error.message)
    const took = reason === null
    // In Python True equals 1, so also Literal[1, 2] takes it.
    if (model === 'TLitInt' && args === '{"v": true}') expect([took, strict]).toEqual([false, true])
    else if (took !== strict && !OTHER_NUMBERS.test(args)) wrong.push({ args, strict, reason })
    // It never takes what Python refuses, and what both take they read alike.
    if (took && !ran) wrong.push({ args, took, ran })
    if (took && ran && JSON.stringify(got) !== JSON.stringify(JSON.parse(read!))) wrong.push({ args, got, read })
    if (!took && !/^invalid arguments: ./.test(reason)) wrong.push({ args, reason })
  }
  expect(wrong).toEqual([])
})
