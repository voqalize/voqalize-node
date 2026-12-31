/** Port of `unit/stage/test_check.py`: what loads but would fail in a call. */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { checkSpec, loadSpec } from '../../../src/stage/index.ts'
import * as guard from '../../../src/voice/call-guard.ts'
import { temporaryFolder, voqalize } from '../../support/cli.ts'
import type { Document } from '../../support/stage-spec.ts'

vi.mock('../../../src/voice/call-guard.ts', { spy: true })
afterEach(() => void vi.mocked(guard.looksLikeCall).mockReset())

const SHOW = { id: 'core.show', verb: 'show', class: 'look', args: [{ name: 'target' }], say: '{show: Heading} rings it.' }
const GOOD: Document = {
  stage: 1,
  id: 'shop',
  moves: [
    SHOW,
    {
      id: 'listing.sort', verb: 'sort', class: 'reversible',
      args: [{ name: 'order', enum: ['price_asc'] }], say: '{sort: price_asc} sorts it.',
    },
    { id: 'cart.add', class: 'confirmed', args: [{ name: 'path' }], objects: ['cart'] },
  ],
  slices: [{ id: 'cart', fields: [{ name: 'count', type: 'integer' }] }],
  events: [{ id: 'cart.changed', slice: 'cart' }],
}
const withMoves = (...moves: Document[]): Document => ({ ...GOOD, moves })
const messages = (spec: Document, budgetTokens?: number): string[] => checkSpec(loadSpec(spec), { budgetTokens }).map(String)

test('a good spec has nothing to say', () => expect(messages(GOOD)).toEqual([]))

test('the real guard runs on every cue', () => {
  vi.mocked(guard.looksLikeCall).mockImplementation((text) => (text.includes('{sort') ? true : null))
  const found = messages(GOOD)
  expect(found).toContain("error: listing.sort: a reply opening with '{sort: price_asc}' is taken for a function call written as text and held back: choose another verb")
  expect(found).toContain("error: core.show: a reply opening with '{show: Rooms}' is held until more comes: its speech waits")
})

test('the guard hears a cue grow: what it would take for a call on the way counts', () => {
  vi.mocked(guard.looksLikeCall).mockImplementation((text) => text === '{sort')
  expect(messages(GOOD)).toEqual([expect.stringMatching(/^error: listing.sort: a reply opening with .* is taken for a function call/)])
})

test('a cue that nobody is taught, or that is taught wrong', () => {
  expect(messages(withMoves({ ...SHOW, say: '' }))).toEqual(['warning: core.show: no say line: the model is never taught {show: …}'])
  expect(messages(withMoves({ ...SHOW, say: '{ring: Heading} rings it.' }))).toEqual([
    'warning: core.show: its say line never writes {show: …}, so the model learns no example of it',
    'error: core.show: its say line teaches {ring: …}, which no move declares: the model writes it and it is dropped',
  ])
})

test('a change with nothing to catch its promise', () => {
  expect(messages(withMoves({ id: 'cart.add', class: 'confirmed' }))).toEqual([
    'warning: cart.add: a move that changes the page with no claims or objects: a reply promising it and never sending it goes unnoticed',
  ])
  expect(messages(withMoves({ id: 'tab.focus', class: 'look' }))).toEqual([])
})

test("the prompt's budget, and a slice that nothing fills", () => {
  const long = { ...SHOW, say: `{show: Heading} ${'x'.repeat(4000)}` }
  expect(messages({ ...withMoves(long), events: [] }, 500)).toEqual([
    'warning: spec: the cue lines take about 1004 tokens in every request; the budget is 500',
    'warning: cart: no event changes this slice: it always reads unknown',
  ])
  expect(messages(withMoves(long), 1004)).toEqual([])
})

test('the command fails on an error, and on a warning with --strict', async () => {
  const folder = temporaryFolder()
  const file = (name: string, spec: Document): string => {
    writeFileSync(join(folder, name), JSON.stringify(spec))
    return join(folder, name)
  }
  const good = file('good.json', GOOD)
  const warned = file('warned.json', withMoves({ id: 'cart.add', class: 'confirmed' }))
  const bad = file('bad.json', withMoves({ ...SHOW, say: '{ring: x}' }))
  const run = async (...argv: string[]) => voqalize('stage', 'check', ...argv)
  expect((await run(good)).code).toBe(0)
  expect((await run(warned)).code).toBe(0)
  expect((await run('--strict', warned)).code).toBe(1)
  expect(await run(bad)).toMatchObject({ code: 1, stdout: expect.stringContaining('1 error, 1 warning') })
})

// Not in Python's file.

test('the budget counts characters as Python does, not halves of an emoji', () => {
  const say = `{show: X}${'🛒'.repeat(31)}`
  expect(messages(withMoves({ ...SHOW, say }), 10)).toEqual([])
  expect(messages(withMoves({ ...SHOW, say }), 9)).toHaveLength(1)
})

test('a very long value does not make the check slow', () => {
  const order = { name: 'order', enum: ['x'.repeat(200_000)] }
  expect(messages(withMoves({ ...SHOW, args: [order] }))).toEqual([])
  expect(vi.mocked(guard.looksLikeCall).mock.calls.length).toBeLessThan(100)
})
