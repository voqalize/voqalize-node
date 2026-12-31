/** Every test runs: one that is switched off passes, and nobody sees it. */
import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { REPO_ROOT } from '../parity/runners/bench.ts'

const OFF = 'skip|todo|skipIf|runIf|only|fails'
const SWITCHES = [
  // test.skip, describe.concurrent.only, it.skipIf(...); also on what a test is given: ctx.skip()
  new RegExp(String.raw`\b(?:test|it|describe|suite|ctx|context|task)\b(?:\s*\.\s*\w+)*\s*\.\s*(?:${OFF})\b`),
  // test('x', { skip: true }, ...), and with any value
  new RegExp(String.raw`\b(?:test|it|describe|suite)\b[^'"\`\n]*(['"\`]).*?\1\s*,\s*\{[^}]*\b(?:${OFF})\s*:\s*(?!false\b)`),
  // test('x', ({ skip }) => ...)
  /\(\s*\{[^}]*\bskip\b[^}]*\}\s*\)\s*=>/,
  /\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/,
]
const switchedOff = (source: string): boolean => SWITCHES.some((pattern) => pattern.test(source))

test('no test is switched off', () => {
  const files = globSync(['test/**/*.test.ts', 'parity/**/*.test.ts'], { cwd: REPO_ROOT, exclude: ['**/node_modules/**'] })
  expect(files.length).toBeGreaterThan(60)
  const found = files.filter((file) => file !== 'test/no-skips.test.ts' && switchedOff(readFileSync(join(REPO_ROOT, file), 'utf8')))
  expect(found).toEqual([])
})

test.each([
  "test.skip('x', () => {})", "test.todo('x')", "describe.concurrent.skip('x', () => {})", "it.skipIf(process.env.CI)('x', () => {})",
  "test.runIf(false)('x', () => {})", "test.only('x', () => {})", "test.fails('x', () => {})", "test\n  .skip('x', () => {})",
  "test('x', { skip: true }, () => {})", "test('x', { timeout: 1, todo: true }, async () => {})", "test('x', { skip: noGo }, () => {})",
  "test('x', (ctx) => ctx.skip())", "test('x', ({ skip }) => skip())", "xit('x', () => {})",
])('%s is seen', (source) => expect(switchedOff(source)).toBe(true))

test.each(["test('x', () => {})", "test.each([1])('x', () => {})", "ToolChoice.only('show')", "expect(run()).toBe('nope, only: types')", "test('x, only: y', () => {})", "test('x', { timeout: 1 }, () => {})"])(
  '%s is a test that runs', (source) => expect(switchedOff(source)).toBe(false),
)
