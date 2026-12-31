/**
 * Port of `unit/test_flat_parameters.py`, as far as there is something to port. That file pins what google-genai
 * and pydantic do with a function's own parameters: flat ones that pass, flat ones that raise, forward
 * references, the interactions path, and `_ready`, which rebuilds the model. A tool in Node has no parameters
 * of its own: it takes one object, checked by its schema. So only the rule that they justify is left:
 * `one_model_parameter_parses_every_one_of_them`, and a class that is defined further down.
 */
import { expect, test } from 'vitest'
import { z } from 'zod'
import { tool } from '../../src/voice/index.ts'

const turn = { signal: new AbortController().signal }

test('one input object gives every field as its schema reads it', async () => {
  const Payload = z.object({
    section: z.enum(['glucose', 'meals']), when: z.iso.date(), amount: z.string().regex(/^\d+\.\d\d$/), ref: z.uuid(), tags: z.array(z.string()).default([]),
  })
  const show = tool({ name: 'show', description: '', input: Payload, run: (payload) => payload })
  const sent = { section: 'glucose', when: '2026-08-26', amount: '1.50', ref: '0'.repeat(8) + '-0000-0000-0000-' + '0'.repeat(12) }
  expect(await show.call(sent, turn)).toEqual({ ...sent, tags: [] })
  for (const [field, wrong] of Object.entries({ section: 'x', when: '26-08-2026', amount: 1.5, ref: '0' })) {
    await expect(show.call({ ...sent, [field]: wrong }, turn)).rejects.toThrow(`${field}: `)
  }
})

test('a part that is defined further down is declared', () => {
  const Compare = z.object({ get rows() { return z.array(Row) } })
  const Row = z.object({ name: z.string() })
  expect(tool({ name: 'compare', description: '', input: Compare, run: () => 1 }).parameters['properties']).toEqual({
    rows: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  })
})
