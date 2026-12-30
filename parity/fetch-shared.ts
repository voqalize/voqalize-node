/**
 * Fetches the shared half of the bench, `sdk/parity/` of voqalize/voqalize, at the commit in
 * `parity/SHARED_PIN`, into `parity/.shared/`. Does nothing when it is there already.
 *
 *     npm run parity:fetch
 *
 * To work on both repos at once, set `VOQALIZE_SHARED` instead (see `runners/shared.ts`).
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const REPOSITORY = 'https://github.com/voqalize/voqalize.git'
const FOLDER = 'sdk/parity'

const here = import.meta.dirname
/** The checkout. The bench itself is `sdk/parity` inside it. */
export const CHECKOUT = join(here, '.shared')

/** The pinned commit: a full id, so that it cannot move as a branch would. */
export function sharedPin(file = join(here, 'SHARED_PIN')): string {
  const pin = readFileSync(file, 'utf8').trim()
  if (!/^[0-9a-f]{40}$/.test(pin)) throw new Error(`parity/SHARED_PIN is not a full commit id: ${JSON.stringify(pin)}`)
  return pin
}

function git(args: string[], quiet = false): { ok: boolean; out: string } {
  // GIT_* variables of a surrounding git command (a hook) would point at this repo.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE)$/.test(key)))
  const run = spawnSync('git', ['-C', CHECKOUT, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', quiet ? 'ignore' : 'inherit'] })
  if (run.error) throw run.error
  return { ok: run.status === 0, out: run.stdout.trim() }
}

/** What is checked out, or why it cannot be used. */
export function checkoutState(): { commit: string | null; changed: string } {
  if (!existsSync(join(CHECKOUT, '.git'))) return { commit: null, changed: '' }
  const head = git(['rev-parse', 'HEAD'], true)
  return { commit: head.ok ? head.out : null, changed: head.ok ? git(['status', '--porcelain']).out : '' }
}

function main(): number {
  const pin = sharedPin()
  const { commit, changed } = checkoutState()
  if (changed !== '') {
    process.stderr.write(`parity/.shared has changes of its own, which this would lose:\n${changed}\n`)
    return 1
  }
  if (commit === pin) {
    process.stdout.write(`the shared bench is at ${pin}\n`)
    return 0
  }
  mkdirSync(CHECKOUT, { recursive: true })
  const steps = [
    ['init', '--quiet'],
    ['sparse-checkout', 'set', FOLDER],
    ['fetch', '--quiet', '--depth=1', '--filter=blob:none', REPOSITORY, pin],
    // The files of the pinned commit come from the same place, when they are checked out.
    ['config', 'remote.origin.url', REPOSITORY],
    ['config', 'remote.origin.promisor', 'true'],
    ['config', 'remote.origin.partialclonefilter', 'blob:none'],
    ['checkout', '--quiet', '--detach', pin],
  ]
  for (const step of steps) {
    if (!git(step).ok) {
      process.stderr.write(`git ${step.join(' ')} failed\n`)
      return 1
    }
  }
  if (!existsSync(join(CHECKOUT, FOLDER, 'PIN'))) {
    process.stderr.write(`${pin} has no ${FOLDER}\n`)
    return 1
  }
  process.stdout.write(`fetched the shared bench at ${pin}\n`)
  return 0
}

if (import.meta.main) process.exit(main())
