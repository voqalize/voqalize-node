/**
 * Layer 3: frame behaviour. Runs every shared case (`cases/*.json`) through the SDK and writes what
 * happened to `parity/results/frames.json`. The formats are CONTRACT.md's, "Layer 3"; the judge
 * compares, this file never does.
 *
 *     node parity/runners/frames.ts [--case NAME]... [--cases FOLDER] [--out FILE] [--show] [--logs]
 *
 * Each case is one `runSession` over an in-memory socket, with a clock that moves only in an
 * `advance_ms` step or at the end. After each step the session settles (`settle.ts`), then the
 * frames it wrote and the scripted brain's log are taken.
 *
 * TROUBLE IN A CASE never stops the others and is never silent. It becomes a log entry of the
 * stream `runner` in the step where it happened, which no case expects, so the judge reports it:
 * - an unhandled rejection or an uncaught exception (in production either ends the process);
 * - a real timer, which the SDK must not use;
 * - a session that never settles, or a case that cannot be run. `ended` is then `error`.
 * The exit code is 1 when there was any, also when an error comes only after its case is over.
 * Numbers in `init` and `data` reach the SDK inside JSON text, exactly as the case writes them; what
 * the SDK makes of them is its result.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { fromBinary, fromJson, toBinary, toJson, type JsonValue } from '@bufbuild/protobuf'
import { EnvelopeSchema } from '../../src/wire/gen/voqalize/frames/frames_pb.ts'
import { FakeClock } from './fake/clock.ts'
import { FakeSocket } from './fake/socket.ts'
import { compareCodePoints, fromHex, JsonNumber, JsonObject, parseJson, stringifyJson, toHex, type Json } from './lossless.ts'
import { Gates, scriptedBrain, unknownActions } from './scripted/brain.ts'
import { loadSdk, type Sdk } from './scripted/sdk.ts'
import { startGuard } from './settle-guard.ts'
import { SETTLE_RULE, Watch, type SettleRule } from './settle.ts'
import { BENCH, RESULTS_DIR } from './bench.ts'

// ─── Cases and results ────────────────────────────────────────────────────────

export interface FrameCase {
  name: string
  brain: Json
  steps: JsonObject[]
  queueSize: number | undefined
}

export interface StepResult {
  frames: unknown[]
  log: string[]
  returned?: true
}

export interface CaseResult {
  name: string
  steps: StepResult[]
  ended: 'ok' | 'error' | 'hung'
}

const STEP_KEYS = ['send', 'send_hex', 'open', 'advance_ms', 'hold_writes', 'close'] as const

export function readCase(text: string, name: string): FrameCase {
  const raw = parseJson(text)
  if (!(raw instanceof JsonObject)) throw new Error(`${name}: a case is a JSON object`)
  if (raw.get('name') !== name) throw new Error(`${name}: its name is ${stringifyJson(raw.get('name') ?? null)}`)
  const steps = raw.get('steps')
  if (!Array.isArray(steps) || !steps.every((s) => s instanceof JsonObject) || steps.length === 0) {
    throw new Error(`${name}: steps must be a list of objects`)
  }
  const size = raw.get('inbound_queue_size')
  return {
    name,
    brain: raw.get('brain') ?? null,
    steps,
    queueSize: size instanceof JsonNumber ? Number(size.source) : undefined,
  }
}

export function readCases(dir: string): FrameCase[] {
  const names = readdirSync(dir).filter((file) => file.endsWith('.json'))
  return names.map((file) => readCase(readFileSync(join(dir, file), 'utf8'), file.slice(0, -'.json'.length)))
}

/** Why a case cannot be run at all, or null. */
function unrunnable(c: FrameCase): string | null {
  const unknown = unknownActions(c.brain)
  if (unknown.length > 0) return `the scripted brain does not have: ${unknown.join(', ')}`
  let closed = false
  for (const [i, step] of c.steps.entries()) {
    const keys = STEP_KEYS.filter((key) => step.has(key))
    if (keys.length !== 1) return `step ${i + 1}: must have exactly one of ${STEP_KEYS.join(', ')}`
    if (closed && keys[0] !== 'open' && keys[0] !== 'advance_ms') return 'after "close" only "open" and "advance_ms"'
    closed ||= keys[0] === 'close'
  }
  return closed ? null : 'no step is "close"'
}

// ─── Frames, by the protobuf library and not by the SDK ───────────────────────

/** Protobuf JSON for the library: a whole number beyond 2^53 goes in as text, which it accepts. */
function toProtoJson(json: Json): JsonValue {
  if (json instanceof JsonNumber) {
    const n = Number(json.source)
    return Number.isInteger(n) && !Number.isSafeInteger(n) ? json.source : n
  }
  if (Array.isArray(json)) return json.map(toProtoJson)
  if (json instanceof JsonObject) return Object.fromEntries(json.entries.map(([k, v]) => [k, toProtoJson(v)]))
  return json
}

export function encodeEnvelope(json: Json): Uint8Array {
  return toBinary(EnvelopeSchema, fromJson(EnvelopeSchema, toProtoJson(json)))
}

export function renderEnvelope(data: Uint8Array): JsonValue {
  try {
    return toJson(EnvelopeSchema, fromBinary(EnvelopeSchema, data), { useProtoFieldName: true })
  } catch (error) {
    return { '(undecodable)': toHex(data), error: String(error) }
  }
}

// ─── One case ─────────────────────────────────────────────────────────────────

/** Virtual time after which a session that keeps setting timers counts as hung (as in Go). */
const FAILSAFE_MS = 3_600_000
/** Timers that may fire without time moving before we call it endless. */
const MAX_TIMERS_AT_ONCE = 10_000

/** `late` is told of an error that an earlier case left behind. */
export async function runCase(
  sdk: Sdk, c: FrameCase, rule: Readonly<SettleRule> = SETTLE_RULE, late = (text: string): void => void process.stderr.write(`${text}\n`),
): Promise<CaseResult> {
  const steps = c.steps.map((): StepResult => ({ frames: [], log: [] }))
  const result: CaseResult = { name: c.name, steps, ended: 'error' }
  let current = steps[0]!
  const trouble = (text: string): void => void current.log.push(`[runner] ${text}`)

  const why = unrunnable(c)
  if (why !== null) {
    trouble(`this case cannot run: ${why}`)
    return result
  }

  const watch = new Watch(rule)
  const restore = catchStrayErrors(watch, trouble, late)
  watch.start()
  try {
    await watch.run(async () => {
      const clock = new FakeClock()
      const socket = new FakeSocket(() => watch.touch())
      const gates = new Gates()
      const log = (entry: string): void => {
        watch.touch()
        current.log.push(entry)
      }

      /** Settles, firing the timers that are due already. */
      const settle = async (): Promise<void> => {
        for (let fired = 0; ; fired++) {
          await watch.settled()
          for (const problem of watch.problems.splice(0)) trouble(problem)
          watch.touch()
          if (!clock.fireNext()) {
            const due = clock.nextDue()
            if (due !== null && due <= clock.now()) throw new Error('a timer of the fake clock is due and does not fire')
            return
          }
          if (fired >= MAX_TIMERS_AT_ONCE) throw new Error('the session keeps setting timers that are due at once')
        }
      }
      const advance = async (ms: number): Promise<void> => {
        const target = clock.now() + ms
        for (let due = clock.nextDue(); due !== null && due <= target; due = clock.nextDue()) {
          clock.moveTo(due)
          await settle()
        }
        clock.moveTo(target)
        await settle()
      }

      let ended: 'ok' | 'error' | null = null
      const returned = (how: 'ok' | 'error', error?: unknown): void => {
        watch.touch()
        ended = how
        if (how === 'error') process.stderr.write(`${c.name}: runSession failed: ${describe(error)}\n`)
      }
      const options = { sessionId: 's', allowUnverified: true, queueSize: c.queueSize } as const
      const factory = () => scriptedBrain(sdk, c.brain, log, gates)
      // Promise.try: a stub that throws at the call is a session that failed.
      Promise.try(() => sdk.runSession(socket, { ...options, brain: factory }, { clock })).then(
        () => returned('ok'),
        (error: unknown) => returned('error', error),
      )
      await settle()

      for (const [i, step] of c.steps.entries()) {
        current = steps[i]!
        const wasRunning = i === 0 || ended === null
        const [action, value] = step.entries.find(([key]) => (STEP_KEYS as readonly string[]).includes(key))!
        if (action === 'send') socket.receive(encodeEnvelope(value))
        else if (action === 'send_hex') socket.receive(fromHex(String(value)))
        else if (action === 'open') gates.open(String(value))
        else if (action === 'advance_ms') await advance(Number((value as JsonNumber).source))
        else if (action === 'hold_writes') socket.hold(value === true)
        else socket.drop()
        await settle()

        if (i === steps.length - 1) {
          // Nothing more will come from outside: let time run until the session returns.
          const limit = clock.now() + FAILSAFE_MS
          for (let due = clock.nextDue(); ended === null && due !== null && due <= limit; due = clock.nextDue()) {
            clock.moveTo(due)
            await settle()
          }
        }
        current.frames = socket.take().map(renderEnvelope)
        if (wasRunning && ended !== null) current.returned = true
      }
      result.ended = ended ?? 'hung'
      if (socket.lost > 0) process.stderr.write(`${c.name}: ${socket.lost} message(s) arrived with nobody listening\n`)
    })
  } catch (error) {
    result.ended = 'error'
    trouble(describe(error))
  } finally {
    watch.stop()
    restore()
  }
  return result
}

const describe = (error: unknown): string => (error instanceof Error ? `${error.name}: ${error.message}` : String(error))

/**
 * Takes the process's handlers for stray errors while a case runs. One from an earlier case's
 * leftovers belongs to no step: that case has its result already. `late` gets it.
 */
function catchStrayErrors(watch: Watch, trouble: (text: string) => void, late: (text: string) => void): () => void {
  const undo: (() => void)[] = []
  for (const event of ['unhandledRejection', 'uncaughtException'] as const) {
    const before = process.rawListeners(event) as NodeJS.UncaughtExceptionListener[]
    const listener = (error: unknown): void => {
      const by = Watch.current()
      if (by !== undefined && by !== watch) late(`late ${event} from an earlier case: ${describe(error)}`)
      else {
        watch.touch()
        trouble(`${event}: ${describe(error)}`)
      }
    }
    process.removeAllListeners(event)
    process.on(event, listener)
    undo.push(() => {
      process.off(event, listener)
      for (const l of before) process.on(event, l)
    })
  }
  return () => undo.forEach((f) => f())
}

/** What the runner itself had to say about a step. */
export function troubleIn(step: StepResult): string[] {
  return step.log.filter((entry) => entry.startsWith('[runner] '))
}

/**
 * Runs the cases one after another. `troubled` counts the cases with trouble and the errors that came late.
 * An error between two cases, or after the last, has no listener: Node ends the process with 1.
 */
export async function runCases(
  sdk: Sdk, cases: readonly FrameCase[], enter: (name: string) => void = () => {},
): Promise<{ results: CaseResult[]; troubled: number }> {
  const results: CaseResult[] = []
  let troubled = 0
  const late = (text: string): void => {
    troubled++
    process.stderr.write(`${text}\n`)
  }
  for (const c of cases) {
    enter(c.name)
    const result = await runCase(sdk, c, SETTLE_RULE, late)
    results.push(result)
    const trouble = result.steps.flatMap((s, i) => troubleIn(s).map((entry) => `${c.name}: step ${i + 1}: ${entry}\n`))
    if (trouble.length > 0) troubled++
    for (const line of trouble) process.stderr.write(line)
  }
  return { results, troubled }
}

// ─── The command ──────────────────────────────────────────────────────────────

/** The text of `frames.json`. */
export function writeResults(source: string, results: CaseResult[]): string {
  const cases = results.toSorted((a, b) => compareCodePoints(a.name, b.name))
  return stringifyJson({ source, cases }, { indent: 2 }) + '\n'
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      case: { type: 'string', multiple: true }, cases: { type: 'string', default: join(BENCH, 'cases') },
      out: { type: 'string' }, show: { type: 'boolean' }, logs: { type: 'boolean' },
    },
  })
  const only = values.case
  if (only !== undefined && values.out === undefined && values.show !== true) {
    throw new Error('--case needs --show or --out: parity/results/frames.json always holds every case')
  }
  const cases = readCases(values.cases).filter((c) => only === undefined || only.includes(c.name))
  if (cases.length === 0) throw new Error('no such case')
  const sdk = await loadSdk()
  // What the SDK logs is no result. It fills the screen: many cases are about failures.
  if (values.logs !== true) sdk.silence()

  const guard = startGuard()
  const { results, troubled } = await runCases(sdk, cases, (name) => guard.enter(name))
  await guard.stop()

  const text = writeResults(sdk.source, results)
  if (values.show === true) process.stdout.write(text)
  const out = values.out ?? (only === undefined ? join(RESULTS_DIR, 'frames.json') : undefined)
  if (out !== undefined) {
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, text)
  }
  process.stderr.write(`frames: ran ${cases.length} cases, ${troubled} with trouble\n`)
  return troubled === 0 ? 0 : 1
}

if (import.meta.main) process.exit(await main())
