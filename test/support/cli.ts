import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import { main } from '../../src/cli/main.ts'

/** Runs the `voqalize` command here, and gives what it wrote. */
export async function voqalize(...argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const written = { stdout: '', stderr: '' }
  const code = await main(argv, {
    stdout: (text) => void (written.stdout += text),
    stderr: (text) => void (written.stderr += text),
  })
  return { code, ...written }
}

/** A folder that goes away when the test ends. */
export function temporaryFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), 'voqalize-test-'))
  onTestFinished(() => rmSync(folder, { recursive: true }))
  return folder
}
