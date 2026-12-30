import { z } from 'zod'

export const Urgency = z.enum(['low', 'high', "it's"]).meta({ id: 'Urgency', description: 'How loudly to show it.' })

export const Level = z.literal([1, 2]).meta({ id: 'Level' })

export const Row = z.object({
  label: z.string().describe('What the row is called.'),
  amount: z.number(),
  count: z.int(),
}).meta({ id: 'Row', description: 'One line of the table.' })

export const Node = z.object({
  name: z.string(),
  get children() {
    return z.array(Node)
  },
}).meta({ id: 'Node', description: 'A tree, so a shape can reach itself.' })

export const Filter = z.object({
  query: z.string(),
  limit: z.int().default(0),
  tags: z.array(z.string()).nullable().default(null),
}).meta({ id: 'Filter', description: 'What the person narrowed the list to (only an event reaches this).' })

export const Point = z.object({ x: z.number(), y: z.number() }).meta({ id: 'Point' })
