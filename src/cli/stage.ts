/** `voqalize stage gen`, `check` and `schema`, which print and write what Python's commands do. */
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { errorMessage, isA } from '../internal/safe-text.ts'
import { checkSpec } from '../stage/check.ts'
import { renderBrain, renderJson, renderPrompt, renderTypescript } from '../stage/generate.ts'
import { SCHEMA_FILE } from '../stage/spec-rules.ts'
import { loadSpec, type StageSpec } from '../stage/spec.ts'
import { CliError, type CliArguments, type CliOutput } from './commands.ts'

const tally = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`

/** The spec in this file. Null when there is none that is good, and then it has said why. */
function specAt(path: string, output: CliOutput): StageSpec | null {
  try {
    // As a URL, so that a path is never taken for the text of a spec.
    return loadSpec(pathToFileURL(path))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') output.stderr(`voqalize stage: no spec at ${path}\n`)
    else if (isA(error, RangeError)) output.stderr(`voqalize stage: ${path} is not a valid Stage Spec\n${errorMessage(error)}\n`)
    else throw error
    return null
  }
}

function write(out: string, text: string, what: string, output: CliOutput): void {
  writeFileSync(out, text)
  output.stderr(`${what} → ${out}\n`)
}

export async function runStageGen(args: CliArguments, output: CliOutput): Promise<number> {
  const [path] = args.positionals['spec']!
  return generate(path!, args.flags, output)
}

/** Writes the spec at `path` out into each file that was named. */
export function generate(path: string, files: CliArguments['flags'], output: CliOutput): number {
  const spec = specAt(path, output)
  if (spec === null) return 1
  const given = ['brain', 'ts', 'json', 'prompt'].flatMap((flag) => (files[flag] ? [[flag, String(files[flag])] as const] : []))
  if (given.length === 0) throw new CliError('say what to write: --brain, --ts, --json and/or --prompt')
  const from = { source: path, command: ['voqalize stage gen', path, ...given.map(([flag, out]) => `--${flag} ${out}`)].join(' ') }
  const moves = tally(spec.moves.length, 'move')
  for (const [flag, out] of given) {
    if (flag === 'brain') write(out, renderBrain(spec, from), moves, output)
    else if (flag === 'ts') write(out, renderTypescript(spec, from), moves, output)
    else if (flag === 'json') write(out, renderJson(spec), moves, output)
    else write(out, renderPrompt(spec), tally(spec.promptLines().length, 'cue line'), output)
  }
  return 0
}

export async function runStageCheck(args: CliArguments, output: CliOutput): Promise<number> {
  let [errors, warnings] = [0, 0]
  for (const path of args.positionals['spec']!) {
    const spec = specAt(path, output)
    if (spec === null) return 1
    const cues = spec.moves.filter(({ verb }) => verb !== null).length
    output.stdout(`${path}: ${tally(spec.moves.length, 'move')}, ${tally(cues, 'cue')}; ${spec.sha256.slice(0, 12)}\n`)
    for (const finding of checkSpec(spec, { budgetTokens: args.flags['budget'] as number })) {
      output.stdout(`  ${finding}\n`)
      if (finding.level === 'error') errors++
      else warnings++
    }
  }
  if (errors + warnings > 0) output.stdout(`${tally(errors, 'error')}, ${tally(warnings, 'warning')}\n`)
  return errors > 0 || (args.flags['strict'] === true && warnings > 0) ? 1 : 0
}

export async function runStageSchema(args: CliArguments, output: CliOutput): Promise<number> {
  const text = readFileSync(SCHEMA_FILE, 'utf8')
  const out = args.flags['out']
  if (out) write(String(out), text, 'stage.schema.json', output)
  else output.stdout(text)
  return 0
}
