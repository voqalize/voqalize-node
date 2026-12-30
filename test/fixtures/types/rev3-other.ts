import { z } from 'zod'
import { defineAction } from '../../../src/index.ts'

export const Ping = defineAction('ping', z.object({ n: z.int() }).describe('From elsewhere.'))

export const Pos = z.object({ x: z.int() }).meta({ id: 'Pos' })
