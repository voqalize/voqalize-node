/**
 * Layer 4: Stage. Runs every shared case (`stage/cases/*.json`) through `Stage`, `Mirror`,
 * `StagePageEvents` and the labels, and writes what happened to `parity/results/stage.json`. The
 * formats are CONTRACT.md's, "Layer 4"; the judge compares, this file never does.
 *
 *     node parity/runners/stage.ts [--case NAME]... [--cases FOLDER] [--out FILE] [--show]
 *
 * It does what `python/stage_runner.py` does, in the same order. One `Stage` per case, on a clock that
 * only an `advance_…` step or the fake sleep of `watch` moves. Everything but a turn and a watch is
 * synchronous, so both orders, of events and of log lines, are the result.
 *
 * An error that leaves the Stage is the event `raised <name> <message>`, and the case goes on.
 *
 * TROUBLE IN A CASE is a log line that starts with `[runner]`, which no case expects: a Stage that
 * cannot be made, a value that JSON cannot hold (a field that is undefined), a step that never ends,
 * a real timer, an error that nobody caught. The exit code is then 1.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { BENCH, RESULTS_DIR } from './bench.ts'
import { describe, inBubble, RUNNER, type Bubble } from './bubble.ts'
import { compareCodePoints, JsonNumber, JsonObject, parseJson, stringifyJson, toPlain, type Json } from './lossless.ts'
import { startGuard } from './settle-guard.ts'
import { loadStageSdk, type StageSdk, type StageTypes } from './scripted/sdk.ts'

type Landing = StageTypes.Landing
type Move = StageTypes.Move
type RawCue = StageTypes.RawCue
type Running = StageTypes.Running
type Stage = StageTypes.Stage
type StageProgress = StageTypes.StageProgress
type StageResult = StageTypes.StageResult

// ─── Cases and results ────────────────────────────────────────────────────────

export interface StageCase {
  readonly name: string
  readonly json: JsonObject
  readonly steps: readonly JsonObject[]
}

export interface StageStepResult {
  events: string[]
  log: string[]
}

export interface StageCaseResult {
  name: string
  steps: StageStepResult[]
}

export function readCase(text: string, name: string): StageCase {
  const json = parseJson(text)
  if (!(json instanceof JsonObject)) throw new Error(`${name}: a case is a JSON object`)
  if (json.get('name') !== name) throw new Error(`${name}: its name is ${stringifyJson(json.get('name') ?? null)}`)
  const steps = json.get('steps')
  if (!Array.isArray(steps) || steps.length === 0 || !steps.every((s) => s instanceof JsonObject)) {
    throw new Error(`${name}: steps must be a list of objects`)
  }
  return { name, json, steps }
}

export function readCases(dir: string): StageCase[] {
  const names = readdirSync(dir).filter((file) => file.endsWith('.json'))
  return names.map((file) => readCase(readFileSync(join(dir, file), 'utf8'), file.slice(0, -'.json'.length)))
}

const object = (json: Json | undefined): JsonObject => {
  if (json === undefined) return new JsonObject()
  if (!(json instanceof JsonObject)) throw new TypeError(`expected an object, got ${stringifyJson(json)}`)
  return json
}
const list = (json: Json | undefined): Json[] => {
  if (json === undefined) return []
  if (!Array.isArray(json)) throw new TypeError(`expected a list, got ${stringifyJson(json)}`)
  return json
}
const text = (json: Json | undefined, otherwise?: string): string => {
  if (json === undefined && otherwise !== undefined) return otherwise
  if (typeof json !== 'string') throw new TypeError(`expected text, got ${stringifyJson(json ?? null)}`)
  return json
}
const number = (json: Json | undefined, otherwise?: number): number => {
  if (json === undefined && otherwise !== undefined) return otherwise
  if (!(json instanceof JsonNumber)) throw new TypeError(`expected a number, got ${stringifyJson(json ?? null)}`)
  return Number(json.source)
}
const texts = (json: Json | undefined): string[] => list(json).map((item) => text(item))
const sameTexts = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((item, i) => item === b[i])

// ─── Rendering, the same for every language ───────────────────────────────────

/** JSON as Python's `json.dumps` writes it by default. Throws on undefined, so no missing field is hidden. */
const dumps = (value: unknown): string => stringifyJson(value, { separators: [', ', ': '], ascii: true })

const wholeMs = (ms: number): number => Math.round(ms)

const shownResult = (r: StageResult) => ({
  call_ref: r.callRef,
  move: r.move,
  outcome: r.outcome,
  detail: r.detail,
  refused: r.refused.map((x) => ({ arg: x.arg, why: x.why, options: x.options })),
  moved: r.moved,
  ms: r.ms,
  fired: r.fired,
  received_ms: r.receivedMs,
  queued_ms: r.queuedMs,
  fired_ms: r.firedMs,
  ringed_ms: r.ringedMs,
  lag_ms: r.lagMs,
  late: r.late,
})

const shownProgress = (p: StageProgress) => ({ call_ref: p.callRef, move: p.move, phase: p.phase, ms: p.ms })

const shownCue = (c: RawCue) => ({
  verb: c.verb,
  args: c.args,
  at: c.at,
  before: c.before,
  unit: c.unit,
  auto: c.auto,
  resolved: c.resolved,
  sentence: c.sentence,
})

const shownLanding = (l: Landing) => ({
  move: l.move.id,
  call_ref: l.callRef,
  elapsed_ms: wholeMs(l.elapsedMs),
  result: l.result === null ? null : shownResult(l.result),
  event: l.event,
  args: l.args === null ? null : new JsonObject(sorted(l.args)),
  cue_args: l.cueArgs,
})

/** By name in code point order; a JavaScript object would put number-like names first. */
const sorted = (args: Readonly<Record<string, unknown>>): [string, Json][] =>
  Object.entries(args).toSorted(([a], [b]) => compareCodePoints(a, b)) as [string, Json][]

const shownRunning = (r: Running) => ({
  move: r.move.id,
  call_ref: r.callRef,
  phase: r.phase,
  elapsed_ms: wholeMs(r.elapsedMs),
  shown: r.shown,
})

function shownHandled(value: ReturnType<Stage['handle']>): unknown {
  if (value === null) return null
  switch (value.type) {
    case 'stageResult':
      return { result: shownResult(value) }
    case 'stageProgress':
      return { progress: shownProgress(value) }
    case 'folded':
      return { folded: { slice: value.slice, version: value.version, note: value.note, changed: value.changed, ask: value.ask } }
    default:
      throw new Error(`handle returned something without a type: ${String(value satisfies never)}`)
  }
}

// ─── One case ─────────────────────────────────────────────────────────────────

/** Where the clock starts. Python's starts at 1000 s. */
const START_MS = 1_000_000
const CLASSES = ['look', 'navigate', 'reversible', 'confirmed'] as const

/** A step that returns nothing, unlike one that returns null. */
const NOTHING = Symbol('nothing')
/** What a step returns, as JSON text. */
class Rendered {
  readonly json: string
  constructor(json: string) {
    this.json = json
  }
}
type Returned = Rendered | typeof NOTHING

/** What the script makes fail, told apart from every error of the SDK by its identity. */
class Scripted extends Error {
  override name = 'RuntimeError'
}
/** Ends a `watch` step after its sleeps. */
class Stop extends Error {}

/** A mistake of the case or the runner, which must not pass for a result of the Stage. */
class RunnerError extends Error {}

class Run {
  events: string[] = []
  #sdk: StageSdk
  #trouble: (text: string) => void
  #options: JsonObject
  #reenter: Map<string, Json[]>
  #fails: Set<number>
  #callbackFails: Map<string, Set<number>>
  #calls = new Map<string, number>()
  #moveIds: Set<string>
  /** Microseconds, so that a step on the grid of 125 ms is exact. */
  #us = 0
  #dispatches = 0
  #stage: Stage
  /** Whether the lines that the SDK logs now belong to the Stage. */
  recording = false

  constructor(sdk: StageSdk, c: StageCase, trouble: (text: string) => void) {
    this.#sdk = sdk
    this.#trouble = trouble
    const options = object(c.json.get('options'))
    this.#options = options
    this.#fails = new Set(list(options.get('dispatch_fails')).map((n) => number(n)))
    this.#callbackFails = new Map(object(options.get('callback_fails')).entries.map(([callback, counts]) => [callback, new Set(list(counts).map((n) => number(n)))]))
    this.#reenter = new Map(object(options.get('reenter')).entries.map(([callback, steps]) => [callback, [...list(steps)]]))

    const spec = c.json.get('spec')
    // As text: only there a number still says whether it was written 1 or 1.0.
    const loaded = spec === undefined ? null : sdk.loadSpec(stringifyJson(spec))
    const moves = loaded?.moveSet() ?? new sdk.MoveSet(list(c.json.get('moves')).map((m) => this.#move(object(m))))
    this.#moveIds = new Set([...moves].map((move) => move.id))
    const has = (name: string): boolean => options.has(name)
    this.#stage = new sdk.Stage({
      dispatch: (action) => this.#dispatch(action),
      moves,
      onDrop: (cue, why) => this.#callback('on_drop', () => dumps({ cue: shownCue(cue), why })),
      onProgress: (progress) => this.#callback('on_progress', () => dumps(shownProgress(progress))),
      onUnkept: (move, phrase, sentence) =>
        this.#callback('on_unkept', () => dumps({ move: move.id, phrase, sentence })),
      mirror: loaded !== null && c.json.get('mirror') === true ? new sdk.Mirror(loaded) : null,
      clock: () => START_MS + this.#us / 1000,
      ...(has('resolve') && { resolve: (move: Move, args: readonly string[]) => this.#resolve(move, args) }),
      ...(has('backstop') && {
        backstop: (...[sentence, index, placed]: Parameters<StageTypes.AutoCues>) => this.#backstop(sentence, index, placed),
      }),
      ...(has('on_landed') && { onLanded: (landing: Landing) => this.#landed(landing) }),
      ...this.#timeouts(),
    })
  }

  #move(m: JsonObject): Move {
    const verb = m.get('verb')
    return new this.#sdk.Move({
      id: text(m.get('id')),
      verb: verb === undefined ? null : text(verb),
      class: text(m.get('class')) as StageTypes.MoveClass,
      args: texts(m.get('args')),
      say: text(m.get('say'), ''),
      claims: texts(m.get('claims')),
      objects: texts(m.get('objects')),
    })
  }

  /** One number, or by class. Both is one mapping: every class at the number, then the map. */
  #timeouts(): Pick<StageTypes.StageOptions, 'resultTimeoutMs'> {
    const one = this.#options.get('result_timeout_ms')
    const byClass = this.#options.get('result_timeouts_ms')
    if (byClass === undefined) return one === undefined ? {} : { resultTimeoutMs: number(one) }
    const every = one === undefined ? {} : Object.fromEntries(CLASSES.map((name) => [name, number(one)]))
    const map = Object.fromEntries(object(byClass).entries.map(([name, ms]) => [name, number(ms)]))
    return { resultTimeoutMs: { ...every, ...map } }
  }

  // ─── The brain's side: every callback records itself ────────────────────────

  /** Records the event, then runs the step that the case has for this call. Never throws because of a value. */
  #callback(name: string, shown: () => string, event = name): void {
    try {
      this.events.push(`${event} ${shown()}`)
    } catch (error) {
      this.#trouble(`${name} got what cannot be written: ${describe(error)}`)
    }
    this.#nested(name)
  }

  /** What the case scripts for this call of a callback: a step, then a failure. */
  #nested(callback: string): void {
    const count = (this.#calls.get(callback) ?? 0) + 1
    this.#calls.set(callback, count)
    this.#callBack(callback)
    if (this.#callbackFails.get(callback)?.has(count)) throw new Scripted(`${callback} failed`)
  }

  /** Runs from inside a callback: the Stage is called back while it is in a call. */
  #callBack(callback: string): void {
    const step = this.#reenter.get(callback)?.shift()
    if (step === undefined || step === null) return
    const [key, value] = this.#action(object(step))
    this.events.push(`nested ${key}`)
    if (key === 'turn' || key === 'watch') throw this.#mistake(`a nested step cannot wait: ${key}`)
    const out = this.#act(key, value)
    if (out !== NOTHING) this.events.push(`nested return ${out.json}`)
  }

  /** Told at once: the Stage may catch what a callback throws. */
  #mistake(what: string): RunnerError {
    this.#trouble(what)
    return new RunnerError(what)
  }

  #action(step: JsonObject): [string, Json] {
    const actions = actionsOf(step)
    if (actions.length !== 1) throw this.#mistake(`a step has exactly one action, not ${actions.length}`)
    return actions[0]!
  }

  /** Not in one step: an error of the rendering is told as ours, one of the Stage is a result. */
  #shown<T>(value: T, render: (value: T) => unknown = (v) => v): Rendered {
    try {
      return new Rendered(dumps(render(value)))
    } catch (error) {
      throw this.#mistake(`the Stage returned what cannot be written: ${describe(error)}`)
    }
  }

  #dispatch(action: Parameters<StageTypes.StageOptions['dispatch']>[0]): void {
    const count = ++this.#dispatches
    this.#callback('dispatch', () => `${action.command} ${dumps(action.payload)}`)
    if (this.#fails.has(count)) throw new Scripted('dispatch failed')
  }

  #resolve(move: Move, args: readonly string[]): string[] | null {
    let out: string[] | null = [...args]
    for (const rule of list(object(this.#options.get('resolve')).get('rules')).map(object)) {
      if (rule.has('move') && rule.get('move') !== move.id) continue
      if (rule.has('args') && !sameTexts(texts(rule.get('args')), args)) continue
      const to = rule.get('to')
      if (to === undefined) throw this.#mistake('a resolve rule needs "to"')
      out = to === null ? null : to === 'upper' ? args.map((arg) => arg.toUpperCase()) : texts(to)
      break
    }
    this.#callback('resolve', () => `${dumps({ move: move.id, args })} -> ${dumps(out)}`)
    return out
  }

  #backstop(...[sentence, index, placed]: Parameters<StageTypes.AutoCues>): StageTypes.AutoCue[] {
    const rule = list(this.#options.get('backstop')).map(object).find((r) => {
      if (r.has('index') && number(r.get('index')) !== index) return false
      if (r.has('contains') && !sentence.includes(text(r.get('contains')))) return false
      if (r.get('placed') === 'none' && placed.length > 0) return false
      return !(r.get('placed') === 'some' && placed.length === 0)
    })
    const added = list(rule?.get('add')).map((cue): StageTypes.AutoCue => {
      const [verb, args, offset] = list(cue)
      return offset === undefined ? [text(verb), texts(args)] : [text(verb), texts(args), number(offset)]
    })
    const shown = { sentence, index, placed }
    this.#callback('backstop', () => `${dumps(shown)} -> ${dumps(added.map(([verb, args, offset = 0]) => [verb, args, offset]))}`)
    return added
  }

  #landed(landing: Landing): string | null {
    const line = object(this.#options.get('on_landed')).get(landing.move.id) ?? null
    this.#callback('on_landed', () => `${dumps(shownLanding(landing))} -> ${dumps(line)}`)
    return line as string | null
  }

  // ─── Steps ──────────────────────────────────────────────────────────────────

  async step(step: JsonObject): Promise<void> {
    this.recording = true
    try {
      const [key, value] = this.#action(step)
      if (key === 'turn') await this.#turn(list(value))
      else if (key === 'watch') await this.#watch(object(value))
      else {
        const out = this.#act(key, value)
        if (out !== NOTHING) this.events.push(`return ${out.json}`)
      }
    } catch (error) {
      // What the runner threw has been told already.
      if (!(error instanceof RunnerError)) this.events.push(`raised ${nameOf(error)} ${dumps(messageOf(error))}`)
    } finally {
      this.recording = false
    }
  }

  /** Every step that does not wait. */
  #act(key: string, value: Json): Returned {
    const st = this.#stage
    switch (key) {
      case 'page':
        return this.#page(value)
      case 'advance_ms':
        this.#us += number(value) * 1000
        return NOTHING
      case 'advance_us':
        this.#us += number(value)
        return NOTHING
      case 'send':
        return this.#send(object(value))
      case 'cue':
        return this.#sent(() => st.cue(this.#rawCue(object(value))))
      case 'landed':
        return this.#landedStep(object(value))
      case 'expire':
        return this.#shown(st.expire(), (results) => results.map(shownResult))
      case 'abandon': {
        const ref = text(object(value).get('call_ref'))
        const detail = object(value).get('detail')
        const result = detail === undefined ? st.abandon(ref) : st.abandon(ref, detail as string | null)
        return this.#shown(result, (r) => (r === null ? null : shownResult(r)))
      }
      case 'holding': {
        const after = object(value).get('after_ms')
        return this.#shown(after === undefined ? st.holding() : st.holding(number(after)), (moves) => moves.map(shownRunning))
      }
      case 'running':
        return this.#shown(st.running(), (moves) => moves.map(shownRunning))
      case 'take_lines':
        return this.#shown(st.takeLines())
      case 'reaction':
        return this.#shown(st.reaction())
      case 'take_reaction':
        return this.#shown(st.takeReaction())
      case 'visitor_spoke':
        st.visitorSpoke()
        return NOTHING
      case 'begin_turn':
        st.beginTurn()
        return NOTHING
      case 'end_turn':
        return this.#shown(st.endTurn(), (unkept) => unkept.map((u) => ({ move: u.move.id, phrase: u.phrase, sentence: u.sentence })))
      case 'state':
        return this.#shown(this.#state())
      case 'move_of':
        return this.#shown(st.moveOf(text(value))?.id ?? null)
      case 'shown':
        return this.#shown(st.shown(text(value)))
      case 'mirror':
        return this.#shown(this.#mirror(text(value)))
      case 'landed_ask':
        return this.#shown(this.#sdk.landedAsk(text(value)))
      case 'match_label': {
        const m = object(value)
        return this.#shown(this.#sdk.matchLabel(text(m.get('want')), texts(m.get('options'))))
      }
      default:
        throw this.#mistake(`this runner does not have the step ${key}`)
    }
  }

  #page(value: Json): Returned {
    // Text is the data's JSON text, for NaN and Infinity.
    const data = toPlain(typeof value === 'string' ? parseJson(value) : value)
    this.recording = false // the log of the parsing is not the Stage's
    let event: ReturnType<StageSdk['StagePageEvents']['parse']>
    try {
      event = this.#sdk.StagePageEvents.parse({ type: 'ui-event', data, id: null })
    } finally {
      this.recording = true
    }
    this.events.push(`parsed ${event === null ? 'none' : event.event}`)
    return event === null ? NOTHING : this.#shown(this.#stage.handle(event), shownHandled)
  }

  #send(s: JsonObject): Rendered {
    const move = text(s.get('move'))
    const json = s.get('args')
    // As pairs, a name may repeat: the last one counts, in the place of the first.
    const pairs = Array.isArray(json) ? new JsonObject(json.map((pair) => [text(list(pair)[0]), list(pair)[1] ?? null])) : json
    const args = pairs === undefined ? undefined : (toPlain(pairs) as Record<string, StageTypes.ArgValue> | null)
    const when = s.get('when')
    const queue = s.get('queue')
    const options = {
      ...(when !== undefined && { when: when as 'now' | 'quiet' }),
      ...(queue !== undefined && { queue: queue as boolean }),
    }
    try {
      return this.#sent(() => this.#stage.send(move, args, options))
    } catch (error) {
      if (nameOf(error) === 'Refused') {
        const e = error as StageTypes.Refused
        return this.#shown({ error: 'refused', move: e.move, call_ref: e.callRef, why: e.why, message: e.message })
      }
      // Python's KeyError. Any other RangeError (a stack that is used up, say) is no answer about the move.
      if (error instanceof RangeError && !this.#moveIds.has(move)) return this.#shown({ error: 'unknown_move' })
      throw error
    }
  }

  /** A dispatch that the script made fail comes back as the step's result, as in Python. */
  #sent(send: () => string | null): Rendered {
    let ref: string | null
    try {
      ref = send()
    } catch (error) {
      if (error instanceof Scripted) return this.#shown({ error: 'error', message: error.message })
      throw error
    }
    return this.#shown(ref)
  }

  #rawCue(c: JsonObject): RawCue {
    const resolved = c.get('resolved') ?? null
    return {
      verb: text(c.get('verb')),
      args: texts(c.get('args')),
      at: text(c.get('at'), ''),
      before: number(c.get('before'), 0),
      unit: number(c.get('unit'), 0),
      auto: c.get('auto') === true,
      resolved: resolved === null ? null : texts(resolved),
      sentence: text(c.get('sentence'), ''),
    }
  }

  #landedStep(l: JsonObject): Rendered {
    const moves = l.get('moves')
    const refs = l.has('fits') ? texts(l.get('fits')) : null
    const fits = (landing: Landing): boolean => {
      const ok = refs!.includes(landing.callRef)
      this.#callback('fits', () => `${dumps(shownLanding(landing))} -> ${dumps(ok)}`)
      return ok
    }
    return this.#shown(
      this.#stage.landed(typeof moves === 'string' ? moves : texts(moves), {
        ...(l.has('event') && { event: toPlain(l.get('event')!) }),
        ...(l.has('call_ref') && { callRef: l.get('call_ref') as string | null }),
        ...(refs !== null && { fits }),
      }),
    )
  }

  #state(): unknown {
    const st = this.#stage
    const due = st.nextDeadlineMs()
    const { hello } = st
    return {
      busy: st.busy,
      queued: st.queued,
      next_deadline_ms: due === null ? null : wholeMs(due - START_MS),
      lines_waiting: st.linesWaiting,
      hello: hello === null ? null : { runtime: hello.runtime, contract: hello.contract, url: hello.url, title: hello.title },
      timeouts_ms: Object.fromEntries(CLASSES.map((name) => [name, wholeMs(st.timeoutMs(name))])),
    }
  }

  #mirror(id: string): unknown {
    const { mirror } = this.#stage
    if (mirror === null) throw this.#mistake('a mirror step needs "mirror": true')
    const value = mirror.value(id)
    return {
      slices: mirror.slices,
      version: mirror.slices.includes(id) ? mirror.version(id) : null,
      value: value === undefined ? null : dumps(value),
      read: mirror.read(id),
    }
  }

  async #turn(units: readonly Json[]): Promise<void> {
    const { SpeechStart, SpeechChunk, SpeechEnd } = this.#sdk
    const { events } = this
    async function* source(): AsyncGenerator<InstanceType<typeof SpeechStart | typeof SpeechChunk | typeof SpeechEnd>, void, void> {
      for (const unit of units) {
        const chunks = Array.isArray(unit) ? unit : list(object(unit).get('chunks'))
        events.push('in start')
        yield new SpeechStart()
        for (const chunk of texts(chunks)) {
          events.push(`in chunk ${dumps(chunk)}`)
          yield new SpeechChunk(chunk)
        }
        if (!Array.isArray(unit) && object(unit).get('end') === false) continue
        events.push('in end')
        yield new SpeechEnd()
      }
    }
    try {
      for await (const speech of this.#stage.cued(source())) {
        if (speech.type === 'speechStart') events.push('speak start')
        else if (speech.type === 'speechChunk') events.push(`speak chunk ${dumps(speech.text)}`)
        else events.push('speak end')
      }
    } catch (error) {
      if (!(error instanceof Scripted)) throw error
      events.push(`error ${dumps(error.message)}`)
    }
  }

  async #watch(w: JsonObject): Promise<void> {
    let left = number(w.get('sleeps'))
    const poll = w.get('poll_ms')
    const sleep = async (ms: number): Promise<void> => {
      if (left < 0) {
        // It goes on after its wait failed, and would do so for ever without letting go of the thread.
        this.#trouble('watch waits again after its sleep failed')
        return new Promise(() => {})
      }
      if (left-- === 0) throw new Stop()
      this.events.push(`sleep ${wholeMs(ms)}`)
      this.#us += wholeMs(ms) * 1000
    }
    const onExpired = (result: StageResult): void => this.#callback('on_expired', () => dumps(shownResult(result)), 'expired')
    try {
      await this.#stage.watch(onExpired, { sleep, ...(poll !== undefined && { pollMs: number(poll) }) })
      this.#trouble('watch ended by itself')
    } catch (error) {
      if (!(error instanceof Stop)) throw error
    }
  }
}

const nameOf = (error: unknown): string => (error instanceof Error ? error.name : typeof error)
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const actionsOf = (step: JsonObject): [string, Json][] => step.entries.filter(([key]) => key !== 'note' && key !== 'expect')

/** `late` is told of an error that an earlier case left behind. */
export async function runCase(sdk: StageSdk, c: StageCase, late?: (text: string) => void): Promise<StageCaseResult> {
  const steps = c.steps.map((): StageStepResult => ({ events: [], log: [] }))
  let current = steps[0]!
  const trouble = (line: string): void => void current.log.push(RUNNER + line)
  let run: Run | undefined
  sdk.capture((level, message) => {
    if (run?.recording === true) current.log.push(`${level} ${message}`)
  })
  try {
    await inBubble({ trouble, late }, async (bubble) => {
      try {
        run = new Run(sdk, c, trouble)
      } catch (error) {
        throw new Error(`the Stage of this case cannot be made: ${describe(error)}`, { cause: error })
      }
      for (const [i, step] of c.steps.entries()) {
        current = steps[i]!
        run.events = current.events
        await finished(bubble, run.step(step))
      }
    })
  } finally {
    sdk.capture(null)
  }
  return { name: c.name, steps }
}

/** Waits for a step, and not for ever: one that is not over when nothing runs any more never will be. */
async function finished(bubble: Bubble, step: Promise<void>): Promise<void> {
  let over = false
  const done = step.then(() => void (over = true))
  done.catch(() => {}) // looked at below
  await bubble.settle()
  if (!over) await Promise.race([done, Promise.reject(new Error('the step never ends'))])
}

/** What the runner itself had to say about a step. */
export const troubleIn = (step: StageStepResult): string[] => step.log.filter((line) => line.startsWith(RUNNER))

export async function runCases(
  sdk: StageSdk, cases: readonly StageCase[], enter: (name: string) => void = () => {},
): Promise<{ results: StageCaseResult[]; troubled: number }> {
  const results: StageCaseResult[] = []
  let troubled = 0
  const late = (line: string): void => {
    troubled++
    process.stderr.write(`${line}\n`)
  }
  for (const c of cases) {
    enter(c.name)
    const result = await runCase(sdk, c, late)
    results.push(result)
    const trouble = result.steps.flatMap((s, i) => troubleIn(s).map((line) => `${c.name}: step ${i + 1}: ${line}\n`))
    if (trouble.length > 0) troubled++
    for (const line of trouble) process.stderr.write(line)
  }
  return { results, troubled }
}

// ─── The command ──────────────────────────────────────────────────────────────

/** The text of `stage.json`. Half of a surrogate pair is written as its escape, which `JSON.stringify` does. */
export function writeResults(source: string, results: readonly StageCaseResult[]): string {
  const cases = results.toSorted((a, b) => compareCodePoints(a.name, b.name))
  return stringifyJson({ source, cases }, { indent: 2 }) + '\n'
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      case: { type: 'string', multiple: true }, cases: { type: 'string', default: join(BENCH, 'stage/cases') },
      out: { type: 'string' }, show: { type: 'boolean' },
    },
  })
  const only = values.case
  if (only !== undefined && values.out === undefined && values.show !== true) {
    throw new Error('--case needs --show or --out: parity/results/stage.json always holds every case')
  }
  const cases = readCases(values.cases).filter((c) => only === undefined || only.includes(c.name))
  if (cases.length === 0) throw new Error('no such case')
  const sdk = await loadStageSdk()

  const guard = startGuard()
  const { results, troubled } = await runCases(sdk, cases, (name) => guard.enter(name))
  await guard.stop()

  const out = values.out ?? (only === undefined ? join(RESULTS_DIR, 'stage.json') : undefined)
  const written = writeResults(sdk.source, results)
  if (values.show === true) process.stdout.write(written)
  if (out !== undefined) {
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, written)
  }
  process.stderr.write(`stage: ran ${cases.length} cases, ${troubled} with trouble\n`)
  return troubled === 0 ? 0 : 1
}

if (import.meta.main) process.exit(await main())
