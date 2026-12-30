/**
 * Runs the shared bench's judge on Node's results and prints its report. The judge is a Go program
 * in the shared bench: what it checks is in `CONTRACT.md` there.
 *
 *     node parity/judge.ts              judges parity/results, writes parity/report.md
 *     node parity/judge.ts --python     first runs Python on every shared case. Needed once per
 *                                       SHARED_PIN, as soon as frames, stage or contract is not pending
 *
 * It never runs Node's runners: run those first. The exit code is the judge's: 0 only when nothing
 * is wrong. Needs Go; --python needs uv and make.
 */
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { checkoutState, sharedPin } from './fetch-shared.ts'
import { REPO_ROOT, RESULTS_DIR, sharedPath } from './runners/shared.ts'

/** The judge's command line, with paths that hold wherever it runs. */
export function judgeArgs(shared: string): string[] {
  const at = (...parts: string[]): string => join(REPO_ROOT, 'parity', ...parts)
  return [
    ...['-lang', 'node', '-shared', shared],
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
  if (process.env['VOQALIZE_SHARED'] === undefined) {
    const { commit, changed } = checkoutState()
    if (commit !== sharedPin() || changed !== '') {
      process.stderr.write('parity/.shared is not the bench of parity/SHARED_PIN: run "npm run parity:fetch"\n')
      return 1
    }
  }
  if (values.python === true) {
    const status = run('make', ['python-results'], shared)
    if (status !== 0) return status
  }
  return run('go', ['run', './cmd/report', ...judgeArgs(shared)], shared)
}

if (import.meta.main) process.exit(main())
