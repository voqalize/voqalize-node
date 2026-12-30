/**
 * Port of `unit/test_cli.py`: the TypeScript of `voqalize types`, property by property.
 *
 * Python tests the wire name that an alias gives next to the attribute's name. A field has one name
 * in Node, so that test is about the quotes.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { temporaryFolder, voqalize } from '../support/cli.ts'

const ACTIONS = join(import.meta.dirname, 'screen', 'actions.ts')
const generate = async (...options: string[]): Promise<string> => {
  const { code, stdout, stderr } = await voqalize('types', ACTIONS, ...options)
  expect([code, stderr]).toEqual([0, ''])
  return stdout
}
let ts = ''
beforeAll(async () => void (ts = await generate()))

test('a default is not an optional field', () => {
  expect(ts).toContain('  title: string;')
  expect(ts.split('export type UiAction')[0]).not.toContain('?')
})

test('a field that may be null is a union, not an absence', () => {
  expect(ts).toContain('  caption: string | null;')
})

test('an enum without a name is written in place, and one with a name once', () => {
  expect(ts).toContain("  mode: 'compact' | 'full';")
  expect(ts).toContain('  urgency: Urgency;')
  expect(ts).toContain("export type Urgency = 'low' | 'high';")
})

test('a nested shape is written once and named', () => {
  expect(ts).toContain('  rows: Row[];')
  expect(ts.split('export interface Row {')).toHaveLength(2)
  expect(ts).toContain('  amount: number;')
})

test('a record keeps the type of its values', () => {
  expect(ts).toContain('  meta: Record<string, string>;')
})

test('a name that TypeScript does not take has quotes', () => {
  expect(ts).toContain('  "data-tag": string;')
})

test('an action without fields is an empty object', () => {
  expect(ts).toContain('export type Dismiss = Record<string, never>;')
})

test('the wire name is the one that was given', () => {
  expect(ts).toContain("{ command: 'close_it'; payload: Dismiss }")
  expect(ts).not.toContain("'dismiss'")
})

test('the union holds every action', () => {
  expect(ts).toContain("| { command: 'show_table'; payload: ShowTable }")
  expect(ts).toContain("export type UiActionCommand = UiAction['command'];")
  expect(ts).toContain('export const UI_ACTION_COMMANDS: readonly UiActionCommand[] = [')
  expect(ts).toContain('export function unhandledUiAction(action: never): never {')
})

test('descriptions come along', () => {
  expect(ts).toContain('/** Put the table up. */')
  expect(ts).toContain('/** One line of the table. */')
})

test('marks of reStructuredText become those of Markdown', () => {
  expect(ts).toContain('Answered by `table_closed`;')
  expect(ts).toContain('see `Desk.on_rtvi` for what that does.')
  expect(ts).not.toMatch(/``|:meth:/)
})

test("only this module's actions are written", async () => {
  await import('./screen/other.ts')
  expect(await generate()).not.toContain('Unrelated')
})

test('the union can have another name, and all that is made from it follows', async () => {
  const text = await generate('--union-name', 'DeskAction')
  expect(text).toContain('export type DeskAction =')
  expect(text).toContain('export const DESK_ACTION_COMMANDS: readonly DeskActionCommand[] = [')
  expect(text).toContain('export function asDeskAction(')
  expect(text).toContain('export function unhandledDeskAction(')
  expect(text).not.toContain('UiAction')
})

test('the text is the same every time, and the same in a file', async () => {
  const out = join(temporaryFolder(), 'actions.gen.ts')
  const run = async () => {
    expect(await voqalize('types', ACTIONS, '-o', out)).toEqual({ code: 0, stdout: '', stderr: `2 actions → ${out}\n` })
    return readFileSync(out, 'utf8')
  }
  const first = await run()
  expect(await run()).toBe(first)
  expect(first.split('\n').slice(2)).toEqual(ts.split('\n').slice(2))
})

test('the head names the module and the command', () => {
  expect(ts.split('\n').slice(0, 2)).toEqual([
    `// Generated from ${ACTIONS} by \`voqalize types\`. Do not edit — regenerate with:`,
    `//   voqalize types ${ACTIONS}`,
  ])
})

test('a module that declares nothing is an error', async () => {
  const empty = join(temporaryFolder(), 'empty.ts')
  writeFileSync(empty, 'export const x: number = 1\n')
  expect(await voqalize('types', empty)).toEqual({
    code: 1, stdout: '', stderr: `voqalize types: ${empty} exports nothing that defineAction or defineEvent returned\n`,
  })
})

test('a file that is not there is an error', async () => {
  expect(await voqalize('types', 'nope.ts')).toEqual({ code: 1, stdout: '', stderr: 'voqalize types: no such file: nope.ts\n' })
})
