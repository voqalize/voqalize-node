/** Where the bench's files are. */
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** This repo's root. */
export const REPO_ROOT = join(import.meta.dirname, '..', '..')
export const BENCH = join(REPO_ROOT, 'parity')

/** Raw results: what a runner saw, never a verdict. Not committed. */
export const RESULTS_DIR = join(BENCH, 'results')

/** A file that the pinned Python SDK writes, for example `generatedPath('golden', 'frames.json')`. Not committed. */
export function generatedPath(...parts: string[]): string {
  const path = join(BENCH, 'generated', ...parts)
  if (!existsSync(path)) throw new Error(`${path} is not there: run "npm run parity:generate"`)
  return path
}
