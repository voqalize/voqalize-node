/** `voqalize conformance`: its options, what it prints where, and its exit codes, which are Python's. */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import * as report from '../../src/conformance/report.ts'
import type { Report, RunSuiteOptions, ScenarioResult } from '../../src/conformance/report.ts'
import { pyFloat, pyInt } from '../../src/internal/py-number.ts'
import { python } from '../support/kit-texts.ts'
import { temporaryFolder, voqalize } from '../support/cli.ts'

const result = (name: string, fields: Partial<ScenarioResult> = {}): ScenarioResult => ({
  name, description: 'd', passed: true, durationMs: 1, error: null, traceback: null, skipped: false, skipReason: null, ...fields,
})
const skipped = (name: string): ScenarioResult => result(name, { passed: false, skipped: true, skipReason: 'why' })

vi.mock(import('../../src/conformance/report.ts'), async (original) => ({ ...(await original()), runSuite: vi.fn() }))
const runSuite = vi.mocked(report.runSuite)
const gives = (...results: ScenarioResult[]): void => void runSuite.mockResolvedValue(new report.Report(results))
beforeEach(() => gives(result('greeting')))
afterEach(() => runSuite.mockReset())

const NAMES = python.catalog.map(({ name }) => name).join(', ')
const run = (...options: string[]) => voqalize('conformance', ...options)
const HERE = ['--brain-url', 'ws://h:1', '--no-auth']
/** What the suite was asked for. */
const asked = async (...options: string[]): Promise<[string, RunSuiteOptions]> => {
  await run(...options)
  return runSuite.mock.lastCall!
}
const DEFAULTS = { privateKeyPem: null, includeReference: undefined, includeAuth: false, only: undefined, defaultTimeoutMs: 5_000 }

test('it prints the report, and ends with 0 when nothing failed', async () => {
  expect(await run(...HERE)).toEqual({ code: 0, stdout: `${new report.Report([result('greeting')]).summary()}\n`, stderr: '' })
})

test('a failure ends it with 1', async () => {
  gives(result('greeting', { passed: false, error: 'E: x' }), skipped('barge_in'))
  const { code, stdout, stderr } = await run(...HERE, '--fail-on-skip')
  expect([code, stderr]).toEqual([1, ''])
  expect(stdout).toContain('NON-CONFORMANT')
})

test('a scenario that was left out ends it with 1 only when asked, and says which', async () => {
  gives(result('greeting'), skipped('barge_in'), skipped('user_idle'))
  expect(await run(...HERE)).toMatchObject({ code: 0, stderr: '' })
  const strict = await run(...HERE, '--fail-on-skip')
  expect(strict).toMatchObject({ code: 1, stderr: 'voqalize conformance: --fail-on-skip: 2 scenario(s) skipped: barge_in, user_idle\n' })
  expect(strict.stdout).toContain('CONFORMANT on what ran')
  gives(result('greeting'))
  expect(await run(...HERE, '--fail-on-skip')).toMatchObject({ code: 0, stderr: '' })
})

test('what the options ask for', async () => {
  expect(await asked(...HERE)).toEqual(['ws://h:1', DEFAULTS])
  expect((await asked(...HERE, '--reference'))[1].includeReference).toBe(true)
  expect((await asked(...HERE, '--no-reference'))[1].includeReference).toBe(false)
  expect((await asked(...HERE, '--reference', '--no-reference'))[1].includeReference).toBe(true)
  expect((await asked(...HERE, '--only', 'greeting,barge_in'))[1].only).toEqual(['greeting', 'barge_in'])
  expect((await asked(...HERE, '--only', ''))[1].only).toBeUndefined()
  expect((await asked(...HERE, '--timeout', '0.5'))[1].defaultTimeoutMs).toBe(500)
})

test('numbers as Python reads them', async () => {
  expect(python.numbers.length).toBeGreaterThan(30)
  const same = (read: number | null, python: string | null): void =>
    expect(read).toEqual(python === null ? null : Number(python.replace('inf', 'Infinity')))
  for (const { text, float, int } of python.numbers) {
    same(pyFloat(text), float)
    same(pyInt(text), int)
  }
  expect((await asked(...HERE, '--timeout', '1_0'))[1].defaultTimeoutMs).toBe(10_000)
  expect((await asked(...HERE, '--timeout', '-1'))[1].defaultTimeoutMs).toBe(-1_000)
})

test('the key is read from its file, also with --no-auth, which then only leaves out the bad token', async () => {
  const file = join(temporaryFolder(), 'key.pem')
  writeFileSync(file, 'the key')
  expect((await asked('--brain-url', 'ws://h:1', '--private-key', file))[1]).toEqual({ ...DEFAULTS, privateKeyPem: 'the key', includeAuth: true })
  expect((await asked(...HERE, '--private-key', file))[1]).toEqual({ ...DEFAULTS, privateKeyPem: 'the key' })
  const missing = await run('--brain-url', 'ws://h:1', '--private-key', `${file}.not`)
  expect(missing).toMatchObject({ code: 1, stdout: '' })
  expect(missing.stderr).toMatch(/^voqalize conformance: ENOENT/)
})

test.each([
  [[], '--brain-url is required (or use --self-test)'],
  [['--no-auth'], '--brain-url is required (or use --self-test)'],
  [['--brain-url', 'ws://h:1'], 'pass --private-key to sign a token, or --no-auth'],
  [[...HERE, '--timeout', 'soon'], "--timeout takes a number, not 'soon'"],
  [[...HERE, '--timeout', '0x5'], "--timeout takes a number, not '0x5'"],
  // Python takes these two (approved).
  [[...HERE, '--timeout', 'inf'], "--timeout takes a number, not 'inf'"],
  [[...HERE, '--timeout', 'nan'], "--timeout takes a number, not 'nan'"],
  [[...HERE, '--only', 'greeting,greting'], `--only: there is no scenario 'greting', only: ${NAMES}`],
  [[...HERE, '--only', 'greeting, barge_in,'], `--only: there is no scenario ' barge_in', '', only: ${NAMES}`],
  [['--self-test', '--only', 'x'], `--only: there is no scenario 'x', only: ${NAMES}`],
  [[...HERE, '--timeout', ''], "--timeout takes a number, not ''"],
])('%j is a wrong command line: 2', async (options, says) => {
  expect(await run(...options)).toEqual({ code: 2, stdout: '', stderr: `usage: voqalize conformance [options]\nvoqalize conformance: ${says}\n` })
  expect(runSuite).not.toHaveBeenCalled()
})

test('--self-test needs nothing else, runs all, and closes its brain', async () => {
  let url = ''
  runSuite.mockImplementation(async (brainUrl, options): Promise<Report> => {
    url = brainUrl
    expect(options).toMatchObject({ includeReference: true, defaultTimeoutMs: 2_000, privateKeyPem: expect.stringContaining('PRIVATE KEY') as string })
    expect(options.only).toBeUndefined()
    return new report.Report([result('greeting')])
  })
  expect(await run('--self-test', '--timeout', '2', '--only', 'greeting')).toMatchObject({ code: 0 })
  expect(url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+$/)
  await expect(fetch(url.replace('ws:', 'http:'))).rejects.toThrow('fetch failed')
})
