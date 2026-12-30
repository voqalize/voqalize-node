/** The nested shapes that `actions.ts` takes from here. */
import { z } from 'zod'

export const Urgency = z.enum(['low', 'high']).meta({ id: 'Urgency' })

export const Row = z.object({ label: z.string(), amount: z.number() }).meta({ id: 'Row', description: 'One line of the table.' })
