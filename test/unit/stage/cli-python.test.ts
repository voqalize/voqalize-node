/** `voqalize stage`, against every file and every line that Python's command writes (`parity/python/stage_gen.py`). */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { temporaryFolder, voqalize } from '../../support/cli.ts'
import { readGenerated } from '../../support/python-text.ts'

interface Run {
  readonly argv: readonly string[]
  readonly exit: number
  readonly stdout: string
  readonly stderr: string
  readonly files: Readonly<Record<string, string>>
}

const runs = readGenerated<readonly Run[]>('stage_gen.json')

test('there is a run for every spec', () => {
  const specs = readdirSync(join(import.meta.dirname, '../../../parity/stage/specs'))
  expect(specs.length).toBeGreaterThan(20)
  for (const spec of specs) expect(runs.filter(({ argv }) => argv.includes(`parity/stage/specs/${spec}`)).length).toBeGreaterThan(3)
})

test.each(runs.map((run) => [run.argv.join(' ').slice(0, 100), run] as const))('voqalize %s', async (_, run) => {
  const folder = temporaryFolder()
  const { code, stdout, stderr } = await voqalize(...run.argv.map((word) => word.replace('OUT', folder)))
  const told = (text: string): string => text.replaceAll(folder, 'OUT')
  const files = Object.fromEntries(readdirSync(folder).sort().map((name) => [name, told(readFileSync(join(folder, name), 'utf8'))]))
  expect({ argv: run.argv, exit: code, stdout: told(stdout), stderr: told(stderr), files }).toEqual(run)
})
