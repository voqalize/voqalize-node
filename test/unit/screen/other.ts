/** A second module of actions, to show that only one module is read. */
import { z } from 'zod'
import { defineAction } from '../../../src/index.ts'

export const Unrelated = defineAction('unrelated', z.object({ x: z.int().default(0) }))
