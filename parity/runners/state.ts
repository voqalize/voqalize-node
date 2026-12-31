/**
 * Whether `results/calls.json` is of the files as they are now. The runs take long, so they are not made
 * for every judgement; a file from before an edit would be judged as if it were new.
 *
 * `calls.ts` writes a checksum of all that the runs are made from, and of its result, beside the traces.
 */
import { createHash } from 'node:crypto'
import { existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { REPO_ROOT } from './bench.ts'

/** All that decides what the runs do. */
const INPUTS = [
  'src/**/*', 'package.json', 'package-lock.json', '.node-version',
  'parity/PIN', 'parity/gokit/*', 'parity/python/{relay,brain}.py', 'parity/python/requirements.txt',
  'parity/runners/{bench,brain,calls,calltrace,lossless,state}.ts', 'parity/runners/scripted/sdk.ts',
]
const CALLS = 'parity/results/calls.json'
const STATE = 'parity/results-calls/state.json'

const sha = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex')

/** One checksum of the names and the contents of all inputs. */
export function inputsHash(root = REPO_ROOT): string {
  const files = globSync(INPUTS, { cwd: root, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .toSorted()
  if (files.length === 0) throw new Error(`no inputs under ${root}`)
  return sha(Buffer.from(files.map((file) => `${file.slice(root.length)} ${sha(readFileSync(file))}\n`).join('')))
}

/** Call it when `calls.json` is written, with the checksum from before the runs. */
export function recordState(inputs: string, root = REPO_ROOT): void {
  mkdirSync(dirname(join(root, STATE)), { recursive: true })
  writeFileSync(join(root, STATE), JSON.stringify({ inputs, calls: sha(readFileSync(join(root, CALLS))) }) + '\n')
}

/** Why `calls.json` may not be judged, or null. A missing one is null: the judge itself reports that. */
export function whyOld(root = REPO_ROOT): string | null {
  if (!existsSync(join(root, CALLS))) return null
  if (!existsSync(join(root, STATE))) return `nothing says what ${CALLS} was made from`
  const state = JSON.parse(readFileSync(join(root, STATE), 'utf8')) as { inputs?: unknown; calls?: unknown }
  if (state.calls !== sha(readFileSync(join(root, CALLS)))) return `${CALLS} is not the file that the runs wrote`
  if (state.inputs !== inputsHash(root)) return `${CALLS} is older than src/ or than what makes it`
  return null
}
