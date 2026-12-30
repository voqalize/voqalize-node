/**
 * Layer 7: whole calls. Runs Python's conformance kit against Python's brains and against Node's,
 * every call through the relay (`python/relay.py`), and writes `parity/results/calls.json`. The
 * format and the rules are CONTRACT.md's, "Layer 7".
 *
 *     node parity/runners/calls.ts [--node-brain python] [--out FILE]
 *
 * Node's own kit comes in phase 3, and with it the other half of the runs. The raw traces and the
 * kit's reports stay in `parity/results-calls/`. `--node-brain python` puts Python's brain in the
 * place of Node's, which proves this runner without the SDK; the judge refuses such a file.
 *
 * It exits with 1 when something could not run at all. A difference is a result, for the judge.
 */
import { spawn } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { parseArgs } from 'node:util'
import { BENCH, RESULTS_DIR } from './bench.ts'
import { firstDifference, Keys, normalize, readTrace, type Normalized } from './calltrace.ts'
import { loadSdk } from './scripted/sdk.ts'

const PYTHON = join(BENCH, '.venv', 'bin', 'python')
const TRACES = join(BENCH, 'results-calls')
const RUN_LIMIT_MS = 180_000
/** The connection that the kit opens first, to see whether the brain knows the commands. */
const PROBE = '(probe)'
const PROBE_LINE = /^UserMessage .*"text":"say conformance-probe"/

type Lang = 'python' | 'node'
type Group = 'reference' | 'plain'
const GROUPS: readonly Group[] = ['reference', 'plain']

// ─── Processes ────────────────────────────────────────────────────────────────

/** A program that prints its URL and runs until its input closes. */
async function startServer(command: string, args: string[]): Promise<{ url: string; stop: () => Promise<void> }> {
  const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] })
  let errors = ''
  child.stderr.setEncoding('utf8').on('data', (text: string) => (errors += text))
  const ended = new Promise<number | null>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', resolve)
  })
  const what = `${command} ${args.join(' ')}`
  const lines = createInterface({ input: child.stdout })
  const url = await Promise.race([
    new Promise<string>((resolve) => lines.once('line', resolve)),
    ended.then((code) => Promise.reject(new Error(`${what} ended with ${code}:\n${errors}`))),
  ])
  const stop = async (): Promise<void> => {
    child.stdin.end()
    let hung = false
    const limit = setTimeout(() => {
      hung = true
      child.kill('SIGKILL')
    }, 10_000)
    await ended
    clearTimeout(limit)
    // A brain that does not end when its calls are over holds on to something.
    if (hung) throw new Error(`${what} did not end when it was told to:\n${errors}`)
  }
  return { url, stop }
}

async function output(command: string, args: string[]): Promise<{ exit: number | null; stdout: string; stderr: string }> {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: RUN_LIMIT_MS })
  let [stdout, stderr] = ['', '']
  child.stdout.setEncoding('utf8').on('data', (text: string) => (stdout += text))
  child.stderr.setEncoding('utf8').on('data', (text: string) => (stderr += text))
  const exit = await new Promise<number | null>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', resolve)
  })
  return { exit, stdout, stderr }
}

// ─── One run of a kit ─────────────────────────────────────────────────────────

export interface Verdict {
  readonly name: string
  /** `PASS`, `SKIP`, or `FAIL` with the kit's message. */
  readonly text: string
}

export interface Run {
  readonly group: Group
  readonly brain: Lang
  readonly exit: number | null
  readonly verdicts: readonly Verdict[]
  /** By scenario, and the probe. */
  readonly calls: ReadonlyMap<string, Normalized>
  readonly notes: readonly string[]
  readonly errors: readonly string[]
}

const label = (brain: Lang): string => `python kit + ${brain} brain`

/** The scenario lines of a kit's report. */
export function readVerdicts(report: string): Verdict[] {
  const lines = report.split('\n')
  return lines.flatMap((row, i) => {
    const [, mark, name] = /^ {2}\[(PASS|FAIL|SKIP)\] (\S+)/.exec(row) ?? []
    if (mark === undefined || name === undefined) return []
    const why = mark === 'FAIL' ? /^ +→ (.*)/.exec(lines[i + 1] ?? '')?.[1] : undefined
    return [{ name, text: why === undefined ? mark : `${mark}: ${why}` }]
  })
}

/** Gives each connection its scenario. One that opened another number of them than one is an error. */
export function readRun(group: Group, brain: Lang, exit: number | null, report: string, trace: string): Run {
  const verdicts = readVerdicts(report)
  const connections = readTrace(trace)
  const names = [PROBE, ...verdicts.filter((v) => v.text !== 'SKIP').map((v) => v.name)]
  const where = `${group}: ${label(brain)}`
  const errors: string[] = []
  const notes: string[] = []
  if (connections.size !== names.length) {
    errors.push(`${where}: ${connections.size} connections, want ${names.length}: the probe and one per scenario that ran`)
  }
  const keys = new Keys()
  const calls = new Map<string, Normalized>()
  for (const [i, name] of names.entries()) {
    const events = connections.get(i + 1)
    if (events === undefined) continue
    calls.set(name, normalize(events, keys))
    for (const event of events) {
      if (event['note'] !== undefined && event['kind'] !== 'drop' && event['kind'] !== 'rejected') {
        notes.push(`${where}: ${name}: ${String(event['note'])}`)
      }
    }
  }
  if (!calls.get(PROBE)?.driver.some((event) => PROBE_LINE.test(event))) {
    errors.push(`${where}: connection 1 is not the probe`)
  }
  return { group, brain, exit, verdicts, calls, notes, errors }
}

async function runKit(group: Group, brain: Lang, brainCommand: [string, string[]], privateKey: string): Promise<Run> {
  const files = join(TRACES, `${group}-python-kit-${brain}-brain`)
  const server = await startServer(...brainCommand)
  const relay = await startServer(PYTHON, ['-I', join(BENCH, 'python', 'relay.py'), '--upstream', server.url, '--trace', `${files}.jsonl`])
  const args = ['-I', '-m', 'voqalize.conformance', '--brain-url', relay.url, '--private-key', privateKey]
  const { exit, stdout, stderr } = await output(PYTHON, args)
  await relay.stop()
  await server.stop()
  writeFileSync(`${files}.txt`, stdout + stderr)
  if (readVerdicts(stdout).length === 0) throw new Error(`the kit reported no scenario:\n${stdout}${stderr}`)
  return readRun(group, brain, exit, stdout, readFileSync(`${files}.jsonl`, 'utf8'))
}

// ─── The results ──────────────────────────────────────────────────────────────

interface Cell {
  status: 'same' | 'differs' | 'n/a'
  detail?: string
}

function verdictCell(name: string, runs: readonly Run[]): Cell {
  if (name === PROBE) return { status: 'n/a' }
  const texts = runs.map((run) => run.verdicts.find((v) => v.name === name)?.text ?? '(missing)')
  if (new Set(texts).size === 1) return { status: 'same' }
  return { status: 'differs', detail: runs.map((run, i) => `${label(run.brain)}: ${texts[i]}`).join('\n') }
}

function brainCell(name: string, [a, b]: readonly [Run, Run]): Cell {
  const [x, y] = [a.calls.get(name), b.calls.get(name)]
  if (x === undefined && y === undefined) return { status: 'n/a' }
  if (x === undefined || y === undefined) return { status: 'differs', detail: 'a call in one of the two runs only' }
  const detail = firstDifference(label(a.brain), x.brain, label(b.brain), y.brain)
  return detail === null ? { status: 'same' } : { status: 'differs', detail }
}

/** `calls.json` for the runs of Python's kit: each group with Python's brain and with Node's. */
export function compare(source: string, groups: ReadonlyMap<Group, readonly [Run, Run]>): object {
  const runs = [...groups.values()].flat()
  const count = (run: Run, mark: string): number => run.verdicts.filter((v) => v.text.startsWith(mark)).length
  return {
    source,
    repeats: 1,
    aspects: ['verdict', 'brain frames, Python kit'],
    runs: runs.map((run) => ({
      group: run.group, kit: 'python', brain: run.brain, exit: run.exit ?? -1,
      passed: count(run, 'PASS'), failed: count(run, 'FAIL'), skipped: count(run, 'SKIP'),
    })),
    groups: [...groups].map(([name, pair]) => ({
      name,
      scenarios: [...new Set([PROBE, ...pair.flatMap((run) => run.verdicts.map((v) => v.name))])].map((scenario) => ({
        name: scenario,
        cells: { verdict: verdictCell(scenario, pair), 'brain frames, Python kit': brainCell(scenario, pair) },
      })),
    })),
    notes: runs.flatMap((run) => run.notes),
    errors: runs.flatMap((run) => run.errors),
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { out: { type: 'string', default: join(RESULTS_DIR, 'calls.json') }, 'node-brain': { type: 'string', default: 'node' } },
  })
  if (!existsSync(PYTHON)) throw new Error(`${PYTHON} is not there: run "make -C parity .venv/.installed"`)
  rmSync(TRACES, { recursive: true, force: true })
  mkdirSync(TRACES, { recursive: true })
  mkdirSync(dirname(values.out), { recursive: true })
  const source = values['node-brain'] === 'node' ? (await loadSdk()).source : 'a proof, with no brain of Node'
  const folder = mkdtempSync(join(tmpdir(), 'parity-calls-'))
  try {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    })
    const [secret, open] = [join(folder, 'private.pem'), join(folder, 'public.pem')]
    writeFileSync(secret, privateKey, { mode: 0o600 })
    writeFileSync(open, publicKey)
    const command = (lang: string, group: Group): [string, string[]] =>
      lang === 'python'
        ? [PYTHON, ['-I', join(BENCH, 'python', 'brain.py'), group, open]]
        : [process.execPath, [join(BENCH, 'runners', 'brain.ts'), group, open]]
    const run = (group: Group, brain: Lang): Promise<Run> =>
      runKit(group, brain, command(brain === 'node' ? values['node-brain'] : brain, group), secret)
    // All at once: the kit mostly waits.
    const pairs = GROUPS.map(async (group) => [group, await Promise.all([run(group, 'python'), run(group, 'node')])] as const)
    const groups = new Map<Group, readonly [Run, Run]>(await Promise.all(pairs))
    writeFileSync(values.out, JSON.stringify(compare(source, groups), null, 2) + '\n')
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

if (import.meta.main) await main()
