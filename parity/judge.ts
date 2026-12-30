/**
 * Runs the shared bench's judge on Node's results and prints its report. The judge is a Go program
 * in the shared bench: what it checks is in `CONTRACT.md` there.
 *
 *     node parity/judge.ts              judges parity/results, writes parity/report.md
 *     node parity/judge.ts --python     first runs Python on every shared case. Needed once per
 *                                       SHARED_PIN, as soon as frames, stage or contract is not pending
 *
 * Python's results belong to one SHARED_PIN: --python writes down which. Results of another one, or
 * of nobody knows which, are not given to the judge, which then says that they are absent.
 *
 * It never runs Node's runners: run those first. The exit code is the judge's: 0 only when nothing
 * is wrong. Needs Go; --python needs uv and make.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { checkoutState, sharedPin } from './fetch-shared.ts'
import { REPO_ROOT, RESULTS_DIR, sharedPath } from './runners/shared.ts'

/** Beside Python's results, which the shared bench ignores in git: the pin they were made at. */
const stampFile = (shared: string): string => join(shared, 'results', 'python.pin')

/** Marks Python's results as made at this pin; '' while they are being made. */
export function stampPython(shared: string, pin: string): void {
  if (existsSync(join(shared, 'results'))) writeFileSync(stampFile(shared), pin)
}

/** The folder of Python's results when they are this pin's, else one that is not there. */
export function pythonResults(shared: string, pin: string): string {
  const made = existsSync(stampFile(shared)) ? readFileSync(stampFile(shared), 'utf8') : ''
  return join(shared, 'results', made === pin ? 'python' : 'none-of-this-pin')
}

/** The judge's command line, with paths that hold wherever it runs. */
export function judgeArgs(shared: string, python = join(shared, 'results', 'python')): string[] {
  const at = (...parts: string[]): string => join(REPO_ROOT, 'parity', ...parts)
  return [
    ...['-lang', 'node', '-shared', shared, '-python-results', python],
    ...['-overlay', at('differs.yaml'), '-pins', at('pins'), '-map', at('surface.yaml')],
    ...['-surface', at('surface', 'node.json'), '-results', RESULTS_DIR, '-out', at('report.md')],
  ]
}

function run(command: string, args: string[], cwd: string): number {
  // The shared bench is a Go module that its repo's go.work does not list.
  const done = spawnSync(command, args, { cwd, stdio: 'inherit', env: { ...process.env, GOWORK: 'off' } })
  if (done.error) throw new Error(`cannot run ${command}: ${done.error.message}`)
  return done.status ?? 1
}

function main(): number {
  const { values } = parseArgs({ options: { python: { type: 'boolean' } } })
  const shared = sharedPath()
  // Another copy of the bench is being worked on: whoever does so keeps its results up to date.
  const pinned = process.env['VOQALIZE_SHARED'] === undefined
  if (pinned) {
    const { commit, changed } = checkoutState()
    if (commit !== sharedPin() || changed !== '') {
      process.stderr.write('parity/.shared is not the bench of parity/SHARED_PIN: run "npm run parity:fetch"\n')
      return 1
    }
  }
  if (values.python === true) {
    if (pinned) stampPython(shared, '')
    const status = run('make', ['python-results'], shared)
    if (status !== 0) return status
    if (pinned) stampPython(shared, sharedPin())
  }
  const python = pinned ? pythonResults(shared, sharedPin()) : undefined
  if (python !== undefined && !existsSync(python) && existsSync(join(shared, 'results', 'python'))) {
    process.stderr.write('Python\'s results are not known to be of this SHARED_PIN, so they are not used: run "npm run parity:python"\n')
  }
  return run('go', ['run', './cmd/report', ...judgeArgs(shared, python)], shared)
}

if (import.meta.main) process.exit(main())
