/** Deep nesting, a shape made by a function, shared fields, nullable mixes. */
import { z } from 'zod'
import { defineAction, defineEvent } from '../../../src/index.ts'

const Leaf = z.object({ v: z.int(), note: z.string().nullable() }).meta({
  id: 'Leaf',
  description: 'A leaf.\n\nSecond paragraph with :class:`~a.b.Leaf` and ``code``.',
})

const Branch = z.object({
  leaf: Leaf,
  leaves: z.array(z.array(Leaf)),
  maybe: Leaf.nullable(),
  maybe_list: z.array(Leaf).nullable(),
  by_key: z.record(z.string(), Leaf.nullable()),
  deep: z.record(z.string(), z.array(z.record(z.string(), z.int()))),
}).meta({ id: 'Branch' })

const boxOf = <T extends z.ZodType>(id: string, item: T) => z.object({ item, items: z.array(item) }).meta({ id })

const stamp = { id: z.string(), created: z.string() }

export const PlaceOrder = defineAction('place_order', z.object({
  ...stamp,
  branch: Branch,
  boxed: boxOf('Box_Leaf_', Leaf),
  boxed_str: boxOf('Box_str_', z.string()),
  maybe_strs: z.array(z.string().nullable()).nullable(),
  twice: z.int().nullable().describe('Line one.\nLine two.'),
  weight: z.number(),
}).describe('Place it.'))

export const HTTPRequestSent = defineAction('http_request_sent', z.object({ url: z.string() }))

export const Get2FACode = defineAction('get2_fa_code', z.object({}))

export const TreeChanged = defineEvent('tree_changed', z.object({
  branch: Branch,
  leaf: Leaf.nullable().default(null),
  labels: z.array(z.string()).default([]),
  counts: z.record(z.string(), z.int()).default({}),
  extra_note: z.string().default(''),
}))
