/** Defaults and limits, in shapes that actions, events and both reach. */
import { z } from 'zod'
import { defineAction, defineEvent } from '../../../src/index.ts'

const quantity = z.int().min(1).max(20).default(1).describe('How many.')
const Line = z.object({ sku: z.string(), quantity }).meta({
  id: 'Line',
  description: 'A line of the basket. Both directions reach it.',
})
const Price = z.object({ net: z.number(), gross: z.number() }).meta({ id: 'Price', description: 'Only actions reach this.' })
const Edit = z.object({
  line: Line,
  why: z.string().default('changed'),
  tags: z.array(z.string()).max(3).default([]),
}).meta({ id: 'Edit', description: 'Only events reach this.' })

export const AddItem = defineAction('add_item', z.object({
  sku: z.string().min(1).describe("The item's code."),
  quantity,
  note: z.string().nullable().default(null).describe('What they asked for.'),
  total: z.number().default(0),
  price: Price,
  lines: z.int().default(1),
}).describe('Put an item in the basket.'))

export const BasketShown = defineAction('basket_shown', z.object({ lines: z.array(Line).default([]) }))

export const BasketEdited = defineEvent('basket_edited', z.object({
  edits: z.array(Edit).min(1).describe('What they changed.'),
  page: z.string().default('basket'),
}))
