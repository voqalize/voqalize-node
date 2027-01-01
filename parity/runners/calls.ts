/**
 * Layer 7: whole calls. Runs Python's conformance kit and Go's, as they are published, and Node's own, against
 * Python's brains and against Node's, every call through the relay (`python/relay.py`), and writes `parity/results/calls.json`. The
 * format and the rules are CONTRACT.md's, "Layer 7".
 *
 *     node parity/runners/calls.ts [--node-brain python] [--out FILE]
 *
 * The raw traces and the kits' reports stay in `parity/results-calls/`. `--node-brain python` puts Python's
 * brain in the place of Node's, which proves this runner without a brain of the SDK; the judge refuses such a file.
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
import { BENCH, REPO_ROOT, RESULTS_DIR } from './bench.ts'
import { firstDifference, Keys, normalize, readTrace, type Normalized } from './calltrace.ts'
import { loadSdk } from './scripted/sdk.ts'
import { inputsHash, recordState } from './state.ts'

const PYTHON = join(BENCH, '.venv', 'bin', 'python')
const TRACES = join(BENCH, 'results-calls')
const RUN_LIMIT_MS = 180_000
/** The connection that the kit opens first, to see whether the brain knows the commands. */
const PROBE = '(probe)'
const PROBE_LINE = /^UserMessage .*"text":"say conformance-probe"/

type Lang = 'python' | 'node'
/** Python's kit is what the other two are held to. */
type Kit = 'python' | 'go' | 'node'
const KIT_NAMES: Record<Kit, string> = { python: 'Python', go: 'Go', node: 'Node' }
const KITS: readonly Kit[] = ['python', 'go', 'node']
const OTHER_KITS = KITS.filter((kit) => kit !== 'python')
const BRAINS: readonly Lang[] = ['python', 'node']
type Group = 'reference' | 'plain'
const GROUPS: readonly Group[] = ['reference', 'plain']

// ─── Processes ────────────────────────────────────────────────────────────────

/** A program that prints its URL and runs until its input closes. `stop` rejects when it goes on for `limitMs` after that. */
export async function startServer(command: string, args: string[], limitMs = 10_000): Promise<{ url: string; stop: () => Promise<void> }> {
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
    }, limitMs)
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
  readonly kit: Kit
  readonly brain: Lang
  readonly exit: number | null
  /** What the kit printed, without the times. */
  readonly report: string
  readonly verdicts: readonly Verdict[]
  /** By scenario, and the probe. */
  readonly calls: ReadonlyMap<string, Normalized>
  readonly notes: readonly string[]
  readonly errors: readonly string[]
}

const label = ({ kit, brain }: Pick<Run, 'kit' | 'brain'>): string => `${kit} kit + ${brain} brain`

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
export function readRun(
  { group, kit, brain }: Pick<Run, 'group' | 'kit' | 'brain'>, exit: number | null, report: string, trace: string,
): Run {
  const verdicts = readVerdicts(report)
  const connections = readTrace(trace)
  const names = [PROBE, ...verdicts.filter((v) => v.text !== 'SKIP').map((v) => v.name)]
  const where = `${group}: ${label({ kit, brain })}`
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
  return { group, kit, brain, exit, report: report.replaceAll(/\(\d+ ms\)/g, '(N ms)'), verdicts, calls, notes, errors }
}

async function runKit(
  which: Pick<Run, 'group' | 'kit' | 'brain'>, brainCommand: [string, string[]], kitCommand: [string, string[]],
): Promise<Run> {
  const files = join(TRACES, `${which.group}-${which.kit}-kit-${which.brain}-brain`)
  const server = await startServer(...brainCommand)
  const relay = await startServer(PYTHON, ['-I', join(BENCH, 'python', 'relay.py'), '--upstream', server.url, '--trace', `${files}.jsonl`])
  const [command, args] = kitCommand
  const { exit, stdout, stderr } = await output(command, [...args, '--brain-url', relay.url])
  await relay.stop()
  await server.stop()
  writeFileSync(`${files}.txt`, stdout + stderr)
  if (readVerdicts(stdout).length === 0) throw new Error(`the kit reported no scenario:\n${stdout}${stderr}`)
  return readRun(which, exit, stdout, readFileSync(`${files}.jsonl`, 'utf8'))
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
  return { status: 'differs', detail: runs.map((run, i) => `${label(run)}: ${texts[i]}`).join('\n') }
}

/** One direction of a scenario's call in two runs. */
function framesCell(name: string, side: keyof Normalized, [a, b]: readonly [Run, Run]): Cell {
  const [x, y] = [a.calls.get(name), b.calls.get(name)]
  if (x === undefined && y === undefined) return { status: 'n/a' }
  if (x === undefined || y === undefined) return { status: 'differs', detail: 'a call in one of the two runs only' }
  const detail = firstDifference(label(a), x[side], label(b), y[side])
  return detail === null ? { status: 'same' } : { status: 'differs', detail }
}

/** The first of these cells that differs, or the last. Several are there for one place in the table. */
const worst = (cells: readonly Cell[]): Cell => cells.find((cell) => cell.status === 'differs') ?? cells.at(-1)!

/** `calls.json` for the runs of one matrix: every kit against every brain, in each group. */
export function compare(source: string, runs: readonly Run[]): object {
  const find = (group: Group, kit: Kit, brain: Lang): Run => {
    const run = runs.find((r) => r.group === group && r.kit === kit && r.brain === brain)
    if (run === undefined) throw new Error(`no run ${group}: ${label({ kit, brain })}`)
    return run
  }
  const count = (run: Run, mark: string): number => run.verdicts.filter((v) => v.text.startsWith(mark)).length
  const errors = runs.flatMap((run) => run.errors)
  // The kits print the same for one brain, but for the times.
  for (const group of GROUPS) {
    for (const brain of BRAINS) {
      const a = find(group, 'python', brain)
      for (const kit of OTHER_KITS) {
        const b = find(group, kit, brain)
        const detail = firstDifference(label(a), a.report.split('\n'), label(b), b.report.split('\n'))
        if (detail !== null) errors.push(`${group}: the reports differ: ${detail}`)
      }
    }
  }
  return {
    source,
    repeats: 1,
    aspects: [
      'verdict',
      ...KITS.map((kit) => `brain frames, ${KIT_NAMES[kit]} kit`),
      'driver frames, Python brain', 'driver frames, Node brain',
    ],
    runs: runs.map((run) => ({
      group: run.group, kit: run.kit, brain: run.brain, exit: run.exit ?? -1,
      passed: count(run, 'PASS'), failed: count(run, 'FAIL'), skipped: count(run, 'SKIP'),
    })),
    groups: GROUPS.map((group) => {
      const mine = runs.filter((run) => run.group === group)
      return {
        name: group,
        scenarios: [...new Set([PROBE, ...mine.flatMap((run) => run.verdicts.map((v) => v.name))])].map((name) => ({
          name,
          cells: {
            verdict: verdictCell(name, mine),
            ...Object.fromEntries(KITS.map((kit) => [
              `brain frames, ${KIT_NAMES[kit]} kit`,
              framesCell(name, 'brain', [find(group, kit, 'python'), find(group, kit, 'node')]),
            ])),
            ...Object.fromEntries(BRAINS.map((brain) => [
              `driver frames, ${brain === 'node' ? 'Node' : 'Python'} brain`,
              worst(OTHER_KITS.map((kit) => framesCell(name, 'driver', [find(group, 'python', brain), find(group, kit, brain)]))),
            ])),
          },
        })),
      }
    }),
    notes: runs.flatMap((run) => run.notes),
    errors,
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
  const state = inputsHash() // before the runs: an edit while they run makes the file old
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
    const goKit = join(folder, 'voqalize-go')
    const built = await output('go', ['build', '-C', join(BENCH, 'gokit'), '-o', goKit, 'github.com/voqalize/voqalize-go/cmd/voqalize'])
    if (built.exit !== 0) throw new Error(`Go's kit does not build:\n${built.stderr}`)
    const kits: Record<Kit, [string, string[]]> = {
      python: [PYTHON, ['-I', '-m', 'voqalize.conformance', '--private-key', secret]],
      go: [goKit, ['conformance', '--private-key', secret]],
      node: [process.execPath, [join(REPO_ROOT, 'src', 'cli', 'main.ts'), 'conformance', '--private-key', secret]],
    }
    const matrix = GROUPS.flatMap((group) => KITS.flatMap((kit) => BRAINS.map((brain) => ({ group, kit, brain }))))
    // All at once: a kit mostly waits.
    const runs = await Promise.all(matrix.map((which) =>
      runKit(which, command(which.brain === 'node' ? values['node-brain'] : which.brain, which.group), kits[which.kit])))
    writeFileSync(values.out, JSON.stringify(compare(source, runs), null, 2) + '\n')
    if (values.out === join(RESULTS_DIR, 'calls.json')) recordState(state)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

if (import.meta.main) await main()
