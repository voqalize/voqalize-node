/** Enums of strings and of numbers, and time. */
import { z } from 'zod'
import { defineAction, defineEvent } from '../../../src/index.ts'

const Color = z.enum(['red', 'back\\slash', "it's", 'café']).meta({ id: 'Color', description: 'Colour to paint.' })
const Priority = z.literal([-1, 0, 5]).meta({ id: 'Priority' })
const Ratio = z.literal([0.5, 1.0, 0.25]).meta({ id: 'Ratio' })
const Mode = z.enum(['a', 'b']).meta({ id: 'Mode', description: 'Only an event reaches this.' })

export const SetTheme = defineAction('set_theme', z.object({
  color: Color,
  colors: z.array(Color),
  maybe: Color.nullable(),
  prio: Priority,
  by_prio: z.record(z.string(), Priority),
  ratio: Ratio,
  when: z.iso.datetime(),
  plain: z.string(),
}))

export const ModeChanged = defineEvent('mode_changed', z.object({
  mode: Mode,
  modes: z.array(Mode),
  prio: Priority.nullable().default(null),
  when: z.iso.datetime().nullish(),
}))
