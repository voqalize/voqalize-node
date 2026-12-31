import { expect, test } from 'vitest'
import { z } from 'zod'
import { INPUTS, schemaCases, show } from './schemas.ts'

const cases = schemaCases()

test('there is a tool for each of the 68 models, and every one is declared to both', () => {
  expect(cases).toHaveLength(68)
  for (const { name, openai, gemini } of cases) {
    expect([name, openai]).toMatchObject([name, { name: 'show', description: 'Show.', parameters: { type: 'object', properties: {} } }])
    expect([name, gemini]).toMatchObject([name, {
      name: 'show', description: 'Show.', responseJsonSchema: { type: 'string' },
      parametersJsonSchema: { type: 'object', properties: { args: { type: 'object', properties: {} } }, required: ['args'] },
    }])
  }
})

test('no reference is left', () => {
  expect(JSON.stringify(cases)).not.toMatch(/"\$(ref|defs)"/)
})

test('a tool that cannot be declared says so in its place', () => {
  const [broken] = schemaCases(['Broken'], { Broken: z.object({ v: z.date() }) })
  expect(broken).toEqual({ name: 'Broken', openai: expect.stringMatching(/^\[runner\] /), gemini: expect.stringMatching(/^\[runner\] /) })
  expect(() => schemaCases(['Nobody'])).toThrow('no such case')
})

/** The check beside each schema: a default that is made anew, and one that is told, both arrive. */
test.each([
  ['FacListFull', {}, { v: ['a'] }],
  ['FacStr', {}, { v: 'made' }],
  ['NestedNone', {}, { v: null }],
  ['NestedFac', {}, { v: { x: 1, tone: 'soft', tags: [] } }],
  ['IntBadDef', {}, { v: 0 }],
  ['ComputedAct', {}, { v: 2, total: 4 }],
  ['KeyLitInt', { v: { 1: 5 } }, { v: { 1: 5 } }],
])('%s reads what Python reads', async (name, args, read) => {
  let got: unknown
  const signal = new AbortController().signal
  const tool = Object.assign(show(INPUTS[name]!), { run: (input: unknown) => { got = input } })
  await tool.call(args, { signal })
  expect(got).toEqual(read)
})
