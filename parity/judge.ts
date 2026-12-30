/**
 * Runs the bench's judge on Node's results and prints its report, also into `parity/report.md`.
 * What it checks is in `CONTRACT.md`.
 *
 *     node parity/judge.ts
 *
 * It never runs Node's runners: run those first. A `calls.json` that is not of the files as they are
 * now is refused (`runners/state.ts`): nobody notices an old one. What Python wrote must be what `generated.sha256`
 * says, so old data is never judged against. The exit code is 0 only when nothing is wrong. Needs
 * Go and python3.
 */
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { BENCH, RESULTS_DIR } from './runners/bench.ts'
import { whyOld } from './runners/state.ts'

/** The exit code of a command that writes to this terminal. */
function run(command: string, args: string[], cwd: string): number {
  const done = spawnSync(command, args, { cwd, stdio: 'inherit' })
  if (done.error) throw new Error(`cannot run ${command}: ${done.error.message}`)
  return done.status ?? 1
}

const at = (...parts: string[]): string => join(BENCH, ...parts)
const old = whyOld()
if (old !== null) {
  console.error(`judge: ${old}. Run "npm run parity:calls"`)
  process.exit(1)
}
const checked = run('python3', ['python/checksums.py'], BENCH)
process.exit(
  checked ||
    run('go', [
      ...['run', './cmd/report', '-lang', 'node', '-results', RESULTS_DIR, '-out', at('report.md')],
      ...['-overlay', at('differs.yaml'), '-pins', at('pins')],
      ...['-map', at('surface.yaml'), '-surface', at('surface', 'node.json')],
    ], at('judge')),
)
