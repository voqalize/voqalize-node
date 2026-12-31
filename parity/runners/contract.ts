/**
 * Layer 5: the ready-made brains. Runs every script of `contract/` on `GeminiBrain` and `OpenAIBrain`
 * through `runSession`, and writes what happened to `parity/results/contract.json`. The formats are
 * CONTRACT.md's, "Layer 5"; the judge compares, this file never does.
 *
 *     node parity/runners/contract.ts [--script NAME]... [--engine E]... [--scripts FOLDER] [--out FILE] [--show] [--logs]
 *
 * It does what `python/contract_runner.py` does. The socket, the clock and the settle rule are layer
 * 3's. The model client is scripted one level below the brain (`scripted/models.ts`).
 *
 * TROUBLE IN A RUN goes into the step's `panics` as `[runner] …`, which the judge never accepts:
 * what `frames.ts` lists, a brain that cannot be made, a request that nobody read to its end or
 * aborted, and two turns at once. The exit code is then 1.
 *
 * A script with a synchronous tool is left out: JavaScript cannot tell one. The overlay says so too.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import type { GoogleGenAI } from '@google/genai'
import type { OpenAI } from 'openai'
import { z } from 'zod'
import { systemClock } from '../../src/internal/system-clock.ts'
import { BENCH, RESULTS_DIR } from './bench.ts'
import { describe, inBubble, RUNNER, type Bubble } from './bubble.ts'
import { FakeSocket } from './fake/socket.ts'
import { encodeEnvelope, renderEnvelope } from './frames.ts'
import { compareCodePoints, JsonNumber, JsonObject, parseJson, stringifyJson, toPlain, type Json } from './lossless.ts'
import { pyDumps, pyStr } from './pytext.ts'
import { Gates } from './scripted/brain.ts'
import { ScriptedGemini, ScriptedOpenAI, type Engine } from './scripted/models.ts'
import { loadBrainSdk, type Brain, type BrainSdk, type Session, type Speech, type Turn, type UserMessage } from './scripted/sdk.ts'
import { startGuard } from './settle-guard.ts'

const ENGINES: readonly Engine[] = ['gemini', 'openai']
const CAPABILITIES = ['SPEECH_CANCEL', 'STRING_CONFIG', 'TURN_STEPS', 'REDIAL', 'LATE'].map((name) => `CAPABILITY_${name}`)

// ─── Scripts and results ──────────────────────────────────────────────────────

export interface Script {
  readonly name: string
  readonly engines: readonly Engine[]
  readonly brain: JsonObject
  readonly hops: readonly Json[]
  readonly steps: readonly JsonObject[]
}

export interface ScriptStepResult {
  frames: unknown[]
  tools: string[]
  requests: unknown[]
  context: string[]
  tools_read: number
  panics?: string[]
}

export interface RunResult {
  name: string
  engine: Engine
  steps: ScriptStepResult[]
  ended: 'ok' | 'error' | 'hung'
}

export function readScript(text: string, name: string): Script {
  const raw = parseJson(text)
  if (!(raw instanceof JsonObject)) throw new Error(`${name}: a script is a JSON object`)
  if (raw.get('name') !== name) throw new Error(`${name}: its name is ${stringifyJson(raw.get('name') ?? null)}`)
  const list = (key: string): Json[] => {
    const value = raw.get(key)
    if (!Array.isArray(value)) throw new Error(`${name}: ${key} must be a list`)
    return value
  }
  const steps = list('steps')
  if (steps.length === 0 || !steps.every((s) => s instanceof JsonObject)) throw new Error(`${name}: steps must be objects`)
  const engines = raw.has('engines') ? (list('engines') as Engine[]) : ENGINES
  if (engines.length === 0 || !engines.every((e) => ENGINES.includes(e))) throw new Error(`${name}: an engine that is none`)
  const brain = raw.get('brain') ?? new JsonObject()
  if (!(brain instanceof JsonObject)) throw new Error(`${name}: brain must be an object`)
  return { name, engines, brain, hops: list('hops'), steps }
}

export function readScripts(dir: string): Script[] {
  const names = readdirSync(dir).filter((file) => file.endsWith('.json'))
  return names.map((file) => readScript(readFileSync(join(dir, file), 'utf8'), file.slice(0, -'.json'.length)))
}

/** Whether this language can run a script. */
export const canRun = (script: Script): boolean => script.brain.get('sync_tool') !== true

// ─── The brain ────────────────────────────────────────────────────────────────

const Section = z
  .object({ name: z.enum(['glucose', 'meals']).meta({ title: 'Name', description: 'Section to show.' }) })
  .meta({ title: '_Section', description: 'Which part of the screen to show.' })

type VoiceBrain = InstanceType<BrainSdk['GeminiBrain']> | InstanceType<BrainSdk['OpenAIBrain']>
type Tools = VoiceBrain['tools']

/** `{"$float": "nan" | "inf" | "-inf"}` is that number. */
function withFloats(value: Json): unknown {
  if (Array.isArray(value)) return value.map(withFloats)
  if (!(value instanceof JsonObject)) return toPlain(value)
  const float = value.get('$float')
  if (float !== undefined) return { nan: NaN, inf: Infinity, '-inf': -Infinity }[String(float)]
  return Object.fromEntries(value.entries.map(([key, v]) => [key, withFloats(v)]))
}

/** What both brains of the script share: its tools, and its turns. */
class Coach {
  readonly invoked: string[] = []
  toolsRead = 0
  readonly #sdk: BrainSdk
  readonly #script: JsonObject
  readonly #gates: Gates
  readonly #touch: () => void
  readonly #running = new Set<object>()
  #idle: () => void = () => {}
  #brain!: VoiceBrain
  #tools!: Tools

  constructor(sdk: BrainSdk, script: JsonObject, gates: Gates, touch: () => void) {
    this.#sdk = sdk
    this.#script = script
    this.#gates = gates
    this.#touch = touch
  }

  bind(brain: VoiceBrain): void {
    this.#brain = brain
    const { tool } = this.#sdk
    const output = z.string()
    const wait = async (signal: AbortSignal): Promise<void> => {
      signal.throwIfAborted()
      const { promise, reject } = Promise.withResolvers<never>()
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      await Promise.race([this.#gates.wait('tool'), promise])
    }
    const show = tool({
      name: 'show', description: 'Put a section of the screen in front of the caller.', input: Section, output,
      run: async (args) => {
        this.#note('show', args)
        const note = this.#script.get('note_in_show')
        if (typeof note === 'string') brain.appendNote(note)
        const returns = this.#script.get('show_returns')
        return returns === undefined ? 'shown' : withFloats(returns)
      },
    })
    const ping = tool({
      name: 'ping', description: 'Say hello to nothing in particular.', output, needsResultNow: true,
      run: async () => (this.#note('ping', {}), 'pong'),
    })
    const boom = tool({
      name: 'boom', description: 'Fail.', output, needsResultNow: true,
      run: async () => {
        this.#note('boom', {})
        throw new Error('kaboom')
      },
    })
    const slow = tool({
      name: 'slow', description: 'Take a while.', output,
      run: async (_, { signal }) => (this.#note('slow', {}), await wait(signal), 'done'),
    })
    const lag = tool({
      name: 'lag', description: 'Take a while, then answer.', output, needsResultNow: true,
      run: async (_, { signal }) => (this.#note('lag', {}), await wait(signal), 'late'),
    })
    this.#tools = this.#script.get('gated_tools') === true ? [show, ping, boom, slow, lag] : [show, ping, boom]
  }

  get tools(): Tools {
    this.toolsRead++
    return this.#tools
  }

  get greeting(): string | null {
    const text = this.#script.get('greet')
    return typeof text === 'string' ? text : null
  }

  #note(name: string, args: object): void {
    this.#touch()
    let seen = false
    try {
      seen = this.#brain.session != null
    } catch { /* there is none */ }
    this.invoked.push(`${name} ${stringifyJson(args, { sortKeys: true })} session=${seen}`)
  }

  /** How many turns are going on that no interruption has ended. */
  get turnsRunning(): number {
    return this.#running.size
  }
  interrupted(): void {
    this.#running.clear()
  }
  /** Settles when the next turn has ended. */
  turnEnds(): Promise<void> {
    return new Promise((resolve) => void (this.#idle = resolve))
  }

  async *turn(session: Session, msg: UserMessage, usual: () => AsyncIterable<Speech>): AsyncGenerator<Speech, void, void> {
    const mark = {}
    this.#running.add(mark)
    try {
      yield* this.#scripted(session, msg, usual)
    } finally {
      this.#running.delete(mark)
      this.#idle()
    }
  }

  async *#scripted(session: Session, msg: UserMessage, usual: () => AsyncIterable<Speech>): AsyncGenerator<Speech, void, void> {
    const brain = this.#brain
    const line = this.#script.get('say_line')
    const choice = this.#script.get('respond_with')
    if (line === undefined && choice === undefined) return yield* usual()
    brain.appendNote(msg.text)
    if (line instanceof JsonObject) {
      const remember = line.get('remember')
      yield* brain.sayLine(String(line.get('line')), remember === undefined ? {} : { remember: remember === true })
    }
    if (typeof choice !== 'string') return yield* brain.respond(session)
    const { ToolChoice } = this.#sdk
    const tools = choice === 'none' ? ToolChoice.NONE : choice.startsWith('only:') ? ToolChoice.only(choice.slice(5)) : ToolChoice.AUTO
    yield* brain.respondWith(session, { tools })
  }
}

interface Made {
  readonly brain: VoiceBrain
  readonly context: () => string[]
}

function make(sdk: BrainSdk, engine: Engine, script: Script, coach: Coach, client: object): Made {
  const hops = script.brain.get('max_tool_hops')
  const reasoning = script.brain.get('reasoning')
  const options = {
    systemInstruction: 'be brief',
    ...(hops instanceof JsonNumber && { maxToolHops: Number(hops.source) }),
    ...(script.brain.get('no_report_steps') === true && { reportSteps: false }),
  }
  let made: Made
  if (engine === 'gemini') {
    class GeminiCoach extends sdk.GeminiBrain {
      override get tools(): Tools { return coach.tools }
      override greet(): string | null { return coach.greeting }
      override onUserMessage(session: Session, msg: UserMessage, turn: Turn): AsyncGenerator<Speech, void, void> {
        return coach.turn(session, msg, () => super.onUserMessage(session, msg, turn))
      }
      context(): string[] {
        return geminiContext(sdk.historyOf(this).map((t) => ({ role: (t as { role?: string }).role, parts: this.turnParts(t as never) as PartLike[] })))
      }
    }
    const brain = new GeminiCoach({ ...options, client: client as GoogleGenAI })
    made = { brain, context: () => brain.context() }
  } else {
    class OpenAICoach extends sdk.OpenAIBrain {
      override get tools(): Tools { return coach.tools }
      override greet(): string | null { return coach.greeting }
      override onUserMessage(session: Session, msg: UserMessage, turn: Turn): AsyncGenerator<Speech, void, void> {
        return coach.turn(session, msg, () => super.onUserMessage(session, msg, turn))
      }
      context(): string[] {
        return openaiContext(sdk.historyOf(this).map((t) => ({ role: (t as { role?: string }).role, parts: this.turnParts(t as never) as PartLike[] })))
      }
    }
    const brain = new OpenAICoach({
      ...options, client: client as OpenAI, model: 'gpt-x', ...(typeof reasoning === 'string' && { reasoning }),
    })
    made = { brain, context: () => brain.context() }
  }
  coach.bind(made.brain)
  return made
}

// ─── The conversation, a line per part ────────────────────────────────────────

type PartLike = Readonly<Record<string, unknown>>
interface TurnLike {
  readonly role: string | undefined
  readonly parts: readonly PartLike[]
}

/** `error`, or else `result`, as Python's `dict.get` with a default: a null error counts. */
const outcome = (body: unknown): unknown => {
  if (body instanceof JsonObject) return body.has('error') ? body.get('error') : (body.get('result') ?? null)
  if (typeof body !== 'object' || body === null) return body
  return 'error' in body ? body.error : 'result' in body ? body.result : null
}

export function geminiContext(turns: readonly TurnLike[]): string[] {
  const out: string[] = []
  for (const { role, parts } of turns) {
    const kind = role === 'user' ? 'user' : 'model'
    if (parts.length === 0) out.push(`${kind}: `)
    for (const { text, functionCall, functionResponse } of parts) {
      const call = functionCall as { name?: string; args?: object } | undefined
      const response = functionResponse as { name?: string; response?: object } | undefined
      if (text) out.push(`${kind}: ${String(text)}`)
      else if (call) out.push(`call: ${call.name}${pyDumps(call.args ?? {})}`)
      else if (response) out.push(`result: ${response.name} -> ${pyStr(outcome(response.response ?? {}))}`)
    }
  }
  return out
}

export function openaiContext(turns: readonly TurnLike[]): string[] {
  const calls = turns.flatMap((t) => t.parts).filter((p) => p['type'] === 'function_call')
  const names = new Map(calls.map((p) => [p['call_id'], p['name']]))
  const out: string[] = []
  for (const { role, parts } of turns) {
    const kind = role === 'model' ? 'model' : 'user'
    if (parts.length === 0) out.push(`${kind}: `)
    for (const part of parts) {
      if (part['type'] === 'text') {
        if (part['text']) out.push(`${kind}: ${String(part['text'])}`)
      } else if (part['type'] === 'function_call') {
        const text = String(part['arguments'] || '{}')
        let args: Json = text
        try {
          args = parseJson(text)
        } catch { /* it stays the text */ }
        out.push(`call: ${String(part['name'])}${pyDumps(args)}`)
      } else if (part['type'] === 'function_call_output') {
        const got = outcome(parseJson(String(part['output'] || '{}')))
        out.push(`result: ${String(names.get(part['call_id']) ?? '')} -> ${pyStr(got)}`)
      }
    }
  }
  return out
}

// ─── One script on one engine ─────────────────────────────────────────────────

const START = new JsonObject([['start', true]])
const text = (json: Json | undefined): string => {
  if (typeof json !== 'string') throw new TypeError(`expected text, got ${stringifyJson(json ?? null)}`)
  return json
}

/** `late` is told of an error that an earlier run left behind. */
export async function runScript(sdk: BrainSdk, script: Script, engine: Engine, late?: (text: string) => void): Promise<RunResult> {
  const plan = [START, ...script.steps]
  const steps = plan.map((): ScriptStepResult => ({ frames: [], tools: [], requests: [], context: [], tools_read: 0 }))
  const result: RunResult = { name: script.name, engine, steps, ended: 'error' }
  let current = steps[0]!
  const trouble = (what: string): void => void (current.panics ??= []).push(RUNNER + what)

  await inBubble({ trouble, late }, async (bubble: Bubble) => {
    const socket = new FakeSocket(() => bubble.touch())
    const gates = new Gates()
    const coach = new Coach(sdk, script.brain, gates, () => bubble.touch())
    const { client, requests } = new (engine === 'gemini' ? ScriptedGemini : ScriptedOpenAI)(script.hops, gates)
    let made: Made
    try {
      made = make(sdk, engine, script, coach, client)
      sdk.setVoiceClock(made.brain as Brain, bubble.clock)
    } catch (error) {
      throw new Error(`the brain of this script cannot be made: ${describe(error)}`, { cause: error })
    }
    const { brain } = made
    const send = (json: object): void => socket.receive(encodeEnvelope(parseJson(stringifyJson(json))))

    let ended: 'ok' | 'error' | null = null
    Promise.try(() => sdk.runSession(socket, { sessionId: 's', allowUnverified: true, brain: () => brain }, { clock: bubble.clock })).then(
      () => void (ended = 'ok'),
      (error: unknown) => {
        ended = 'error'
        process.stderr.write(`${script.name} [${engine}]: runSession failed: ${describe(error)}\n`)
      },
    )
    await bubble.settle()

    const speeches: string[] = [] // the ids, in the order in which the speech began
    let turn = 1
    for (const [i, step] of plan.entries()) {
      current = steps[i]!
      const before = { tools: coach.invoked.length, read: coach.toolsRead, requests: requests.bodies.length }
      const actions = step.entries.filter(([key]) => key !== 'note')
      if (actions.length !== 1) throw new Error(`a step has exactly one action, not ${actions.length}`)
      const [action, value] = actions[0]!
      switch (action) {
        case 'start':
          send({ session_start: { session_id: 's', turn_id: 1, wire_version: 3, capabilities: CAPABILITIES } })
          break
        case 'user':
          // Python runs them one after another, we side by side: their order would be anything.
          if (coach.turnsRunning > 0) trouble('two turns at once: the turn before this one has not ended')
          send({ user_message: { turn_id: ++turn, text: text(value) } })
          break
        case 'finalize': {
          const fin = value as JsonObject
          const unit = fin.get('unit')
          const id = unit instanceof JsonNumber ? speeches[Number(unit.source) - 1] : (toPlain(fin.get('speech_id') ?? null) as number | null)
          if (id === undefined || id === null) throw new Error('a finalize for speech that never began')
          send({ finalize: { speech_id: id, heard_text: fin.has('heard') ? text(fin.get('heard')) : '' } })
          break
        }
        case 'open':
          gates.open(text(value))
          break
        case 'set_system':
          brain.systemInstruction = text(value)
          break
        case 'append_note':
          brain.appendNote(text(value))
          break
        case 'advance':
          await bubble.advance(Number((value as JsonNumber).source) * 1000)
          break
        case 'interrupt':
          coach.interrupted()
          send({ interruption: { through_turn: turn } })
          break
        default:
          throw new Error(`this runner does not have the step ${action}`)
      }
      await bubble.settle()
      current.frames = socket.take().map(renderEnvelope)
      for (const frame of current.frames as { speech_start?: { speech_id: string } }[]) {
        if (frame.speech_start !== undefined) speeches.push(frame.speech_start.speech_id)
      }
      current.tools = coach.invoked.slice(before.tools)
      current.requests = requests.bodies.slice(before.requests)
      current.context = made.context()
      current.tools_read = coach.toolsRead - before.read
    }

    socket.drop()
    await bubble.settle()
    await bubble.runOut(() => ended !== null)
    result.ended = ended ?? 'hung'
    const open = requests.leftOpen()
    if (open.length > 0) trouble(`request ${open.join(', ')} neither read to its end nor aborted: the model goes on writing`)
  })
  return result
}

/**
 * Runs a script with the client given, in real time: no clock, no settling, nothing written down. For
 * the real packages over HTTP, whose timers and sockets the bubble cannot hold. Only for scripts whose
 * steps are user messages and finalizes, which the session takes in order.
 */
export async function turnsOverHttp(sdk: BrainSdk, script: Script, engine: Engine, client: object): Promise<void> {
  const coach = new Coach(sdk, script.brain, new Gates(), () => {})
  const { brain } = make(sdk, engine, script, coach, client)
  const socket = new FakeSocket(() => {})
  const send = (json: object): void => socket.receive(encodeEnvelope(parseJson(stringifyJson(json))))
  const over = sdk.runSession(socket, { sessionId: 's', allowUnverified: true, brain: () => brain }, { clock: systemClock })
  send({ session_start: { session_id: 's', turn_id: 1, wire_version: 3, capabilities: CAPABILITIES } })
  const speeches: string[] = []
  let turn = 1
  for (const step of script.steps) {
    const fin = step.get('finalize')
    if (step.has('user')) {
      const ended = coach.turnEnds()
      send({ user_message: { turn_id: ++turn, text: text(step.get('user')) } })
      await ended
      await new Promise(setImmediate) // the session writes its last frames
      for (const frame of socket.take().map(renderEnvelope) as { speech_start?: { speech_id: string } }[]) {
        if (frame.speech_start !== undefined) speeches.push(frame.speech_start.speech_id)
      }
    } else if (fin instanceof JsonObject) {
      send({ finalize: { speech_id: speeches[Number((fin.get('unit') as JsonNumber).source) - 1], heard_text: text(fin.get('heard')) } })
    } else throw new Error(`${script.name}: a step that needs the clock of the bench`)
  }
  socket.drop()
  await over
}

/** What the runner itself had to say about a step. */
export const troubleIn = (step: ScriptStepResult): string[] => (step.panics ?? []).filter((line) => line.startsWith(RUNNER))

export async function runScripts(
  sdk: BrainSdk, scripts: readonly Script[], engines: readonly Engine[] = ENGINES, enter: (name: string) => void = () => {},
): Promise<{ results: RunResult[]; troubled: number }> {
  const results: RunResult[] = []
  let troubled = 0
  const late = (line: string): void => {
    troubled++
    process.stderr.write(`${line}\n`)
  }
  for (const script of scripts.filter(canRun)) {
    for (const engine of script.engines.filter((e) => engines.includes(e))) {
      const name = `${script.name} [${engine}]`
      enter(name)
      const result = await runScript(sdk, script, engine, late)
      results.push(result)
      const trouble = result.steps.flatMap((s, i) => troubleIn(s).map((line) => `${name}: step ${i}: ${line}\n`))
      if (trouble.length > 0) troubled++
      for (const line of trouble) process.stderr.write(line)
    }
  }
  return { results, troubled }
}

// ─── The command ──────────────────────────────────────────────────────────────

/** The text of `contract.json`. */
export function writeResults(source: string, results: readonly RunResult[]): string {
  const runs = results.toSorted((a, b) => compareCodePoints(a.name, b.name) || compareCodePoints(a.engine, b.engine))
  return stringifyJson({ source, runs }, { indent: 2 }) + '\n'
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      script: { type: 'string', multiple: true }, engine: { type: 'string', multiple: true },
      scripts: { type: 'string', default: join(BENCH, 'contract') },
      out: { type: 'string' }, show: { type: 'boolean' }, logs: { type: 'boolean' },
    },
  })
  const { script: only, engine: engines = ENGINES } = values
  const some = only !== undefined || values.engine !== undefined
  if (some && values.out === undefined && values.show !== true) {
    throw new Error('--script and --engine need --show or --out: parity/results/contract.json always holds every run')
  }
  const scripts = readScripts(values.scripts).filter((s) => only === undefined || only.includes(s.name))
  const sdk = await loadBrainSdk()
  if (values.logs !== true) sdk.silence()

  const guard = startGuard()
  const { results, troubled } = await runScripts(sdk, scripts, engines as Engine[], (name) => guard.enter(name))
  await guard.stop()
  if (results.length === 0) throw new Error('nothing ran')

  const written = writeResults(sdk.source, results)
  if (values.show === true) process.stdout.write(written)
  const out = values.out ?? (some ? undefined : join(RESULTS_DIR, 'contract.json'))
  if (out !== undefined) {
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, written)
  }
  process.stderr.write(`contract: ${results.length} runs, ${troubled} with trouble\n`)
  return troubled === 0 ? 0 : 1
}

if (import.meta.main) process.exit(await main())
