/** Actions and events together, shared shapes, an action from another module, names that need quotes. */
import { z } from 'zod'
import { defineAction, defineEvent } from '../../../src/index.ts'
import { Pos } from './rev3-other.ts'

export { Ping } from './rev3-other.ts'

const Payload = z.object({ a: z.int(), b: z.string().nullable() }).meta({ id: 'Payload', description: 'Both directions reach this.' })
const EventOnly = z.object({ c: z.int().default(0), d: Pos, e: z.array(z.string()).nullish() }).meta({ id: 'EventOnly' })

export const Show = defineAction('show', z.object({
  payload: Payload,
  'data-x': z.string(),
  '2x': z.int(),
  $ok: z.string(),
  _u: z.string(),
}))

export const Clicked = defineEvent('ui.clicked', z.object({
  payload: Payload,
  extra: EventOnly,
  when: z.string().nullable().default(null),
}).describe('Clicked it.\n\nSee :func:`do_it` and :attr:`x.y`.'))

export const Typed = defineEvent('typed', z.object({ text: z.string().describe('What was typed */ here.') }))
