/** A module like that of a brain, for `voqalize types`: it imports from its neighbour. */
import { z } from 'zod'
import { defineAction } from '../../../src/index.ts'
import { Row, Urgency } from './shapes.ts'

export const NOT_AN_ACTION = 3

export const ShowTable = defineAction('show_table', z.object({
  rows: z.array(Row),
  title: z.string().default(''),
  caption: z.string().nullable().default(null),
  urgency: Urgency.default('low'),
  mode: z.enum(['compact', 'full']).default('compact'),
  meta: z.record(z.string(), z.string()).default({}),
  'data-tag': z.string().default(''),
}).describe('Put the table up.'))

export const Dismiss = defineAction('close_it', z.object({}).describe(`Take it down again.

Answered by \`\`table_closed\`\`; see :meth:\`Desk.on_rtvi\` for what that does.`))
