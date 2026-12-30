import { z } from 'zod'
import { defineAction, defineEvent } from '../../../src/index.ts'
import { Filter, Level, Node, Point, Row, Urgency } from './screen-shapes.ts'

export const NOT_AN_ACTION = 3

export const ShowTable = defineAction('show_table', z.object({
  rows: z.array(Row),
  title: z.string(),
  caption: z.string().nullable(),
  urgency: Urgency,
  level: Level,
  meta: z.record(z.string(), z.string()),
  extra: z.record(z.string(), z.unknown()),
  anything: z.unknown(),
  'data-tag': z.string(),
  scores: z.array(z.int().nullable()),
  by_id: z.record(z.string(), Row),
  tree: Node.nullable(),
  flag: z.boolean(),
  raw: z.base64(),
  pin: Point.describe('Where it sits.'),
}).describe('Put the table up.'))

export const Dismiss = defineAction('close_it', z.object({}).describe(`Take it down again.

Answered by \`\`table_closed\`\`; see :meth:\`Desk.on_rtvi\` for what that does.
A comment end */ stays inside.`))

export const OpenURL = defineAction('open_url', z.object({ url: z.string(), new_tab: z.boolean() }))

export const RowPicked = defineEvent('row_picked', z.object({
  row: Row,
  index: z.int(),
  note: z.string().nullable().default(null),
  quantity: z.int().default(0),
}).describe('The person picked a row.'))

export const FilterChanged = defineEvent('filter_set', z.object({ filter: Filter, at: Point.nullish() }))

export const Ping = defineEvent('ping', z.object({}))
