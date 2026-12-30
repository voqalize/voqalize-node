/**
 * Where the shared half of the bench is: `sdk/parity/` of voqalize/voqalize at `parity/SHARED_PIN`,
 * fetched by `npm run parity:fetch` into `parity/.shared/`. `VOQALIZE_SHARED` points at another copy
 * (an absolute path to an `sdk/parity` folder), for work on both repos at once.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const here = import.meta.dirname

/** This repo's root. */
export const REPO_ROOT = join(here, '..', '..')

/** Raw results: what a runner saw, never a verdict. Not committed. */
export const RESULTS_DIR = join(REPO_ROOT, 'parity', 'results')

/** A path inside the shared bench, for example `sharedPath('golden', 'frames.json')`. */
export function sharedPath(...parts: string[]): string {
  const root = process.env['VOQALIZE_SHARED'] ?? join(REPO_ROOT, 'parity', '.shared', 'sdk', 'parity')
  if (!existsSync(root)) {
    throw new Error(`no shared bench at ${root}: run "npm run parity:fetch", or set VOQALIZE_SHARED`)
  }
  return join(root, ...parts)
}
