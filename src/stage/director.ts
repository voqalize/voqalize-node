import type { ActionValue } from '../actions.ts'
import type { AppEvent } from '../app-events.ts'
import { SpeechChunk, type Speech } from '../events.ts'
import { currentCall } from '../internal/context.ts'
import { log } from '../internal/logger.ts'
import { handled, isStrayPromise } from '../internal/promises.ts'
import { pyRepr, pyReprValue } from '../internal/py-repr.ts'
import { attempt } from '../internal/safe-text.ts'
import { systemClock } from '../internal/system-clock.ts'
import { raceAbort } from '../internal/turn.ts'
import { SpeechSource, stoppable } from './cued.ts'
import { CueParser, sentences, type AutoCues, type RawCue } from './cues.ts'
import { tokens } from './labels.ts'
import {
  STAGE_CONTRACT,
  StageCue,
  StageMove,
  type Phase,
  type StageEvent,
  type StageHello,
  type StageProgress,
  type StageResult,
} from './messages.ts'
import type { Folded, Mirror } from './mirror.ts'
import { MoveSet, type Move } from './moves.ts'
import { POLICY, type MoveClass } from './policy.ts'
import { claimIn, promiseIn } from './promises.ts'
import { pyEqual } from './py-equal.ts'
import { sleepOn } from './sleep.ts'
import { isListed, isObject, isText, mustBe } from '../internal/must-be.ts'
import { REACT_GAP_MS } from './spec.ts'

/** How long the page waits for a cue's words. A cue's answer may take this much longer. */
export const CUE_WAIT_MS = 45_000
/** How long a finished move is remembered, so that a late result can still correct it. */
export const FINISHED_KEEP_MS = 60_000
/** After how long a move is worth a line such as "still loading": see `Stage.holding`. */
export const HOLDING_LINE_MS = 6_000
/** How long the caller must be quiet before you say a line from `Stage.takeLines`. */
export const LANDING_FLOOR_MS = 300
/** After how long a line in `Stage.takeLines` is too old to say. */
export const LANDING_LINE_KEEP_MS = 8_000
/** How long after a move's result an event may still count as its effect. */
export const LANDED_AFTER_RESULT_MS = 3_000

/** How long the page has to answer a move, by its class, unless you say otherwise. */
export const RESULT_TIMEOUTS_MS: Readonly<Record<MoveClass, number>> = Object.freeze({
  look: 10_000,
  navigate: 25_000,
  reversible: 20_000,
  confirmed: 30_000,
})

/** The value of one argument of a tool's move. */
export type ArgValue = string | number | boolean | readonly string[] | null

/** Turns the arguments of a cue into what the page has, or returns null, or nothing, to drop the cue. */
export type Resolve = (move: Move, args: readonly string[]) => readonly string[] | null | void

/**
 * Why a cue was not sent: `resolve` returned null, the word is no move of yours, or it has too many
 * arguments.
 */
export type Dropped = 'unresolved' | 'unknown_verb' | 'too_many_args'

/** Told of every cue in a reply that was not sent. */
export type OnDrop = (cue: RawCue, why: Dropped) => void

/** Told what a running move is doing. */
export type OnProgress = (progress: StageProgress) => void

/** Told of a move that a turn announced, with these words in this sentence, and never made. */
export type OnUnkept = (move: Move, phrase: string, sentence: string) => void

/** Gives a short line to say about a move that has shown its effect, or null, or nothing, for none. */
export type OnLanded = (landing: Landing) => string | null | void

/** `Stage.send` was asked for the very move that is already running, or waiting. */
export class Refused extends Error {
  override readonly name = 'Refused'
  /** The move's id. */
  readonly move: string
  /** The id of the running one, or null for one that waits. */
  readonly callRef: string | null
  readonly why: 'running' | 'queued'

  constructor(move: string, callRef: string | null, why: 'running' | 'queued') {
    mustBe(isText(move), 'Refused: move', 'text')
    super(`${move} is already ${why}${callRef ? ` (${callRef})` : ''}`)
    this.move = move
    this.callRef = callRef
    this.why = why
  }
}

/** A move that has no result yet. */
export interface Running {
  readonly move: Move
  readonly callRef: string
  /** What the page last said it is doing, or null. */
  readonly phase: Phase | null
  /** How long ago it was sent. */
  readonly elapsedMs: number
  /** Whether the page has already shown its effect. */
  readonly shown: boolean
}

/** A move that has shown its effect, for `onLanded`. */
export interface Landing {
  readonly move: Move
  readonly callRef: string
  /** How long ago it was sent. */
  readonly elapsedMs: number
  /** The page's result, when that is what showed it, or null. */
  readonly result: StageResult | null
  /** The event you gave to `Stage.landed`, or null. */
  readonly event: unknown
  /** The arguments of a tool's move, or null for a cue. */
  readonly args: Readonly<Record<string, ArgValue>> | null
  /** The arguments of a cue, as sent. */
  readonly cueArgs: readonly string[]
}

/** A move that a turn announced and never made. */
export interface Unkept {
  readonly move: Move
  /** The words that announced it. */
  readonly phrase: string
  /** The sentence they are in. */
  readonly sentence: string
}

/** What to ask the model after you have said a line of `Stage.takeLines`, for `appendNote`. */
export function landedAsk(line: string): string {
  return (
    `You have just said: "${line}". Never say that again. Add at most one short sentence ` +
    'about what is now on their screen, in the language you speak, or say nothing.'
  )
}

/** The options of `Stage`. */
export interface StageOptions {
  /** Sends an action to the page: `(action) => this.session.dispatch(action)`. */
  readonly dispatch: (action: ActionValue) => void
  /** The moves your brain knows: `SPEC.moveSet()`, or a list of `Move`. */
  readonly moves: Iterable<Move>
  /** Turns a cue's arguments into what the page has, or drops the cue. */
  readonly resolve?: Resolve | null | undefined
  /** Adds cues to sentences that the model left without one. */
  readonly backstop?: AutoCues | null | undefined
  /** How long the page has to answer: one number, or one per class. `RESULT_TIMEOUTS_MS` by default. */
  readonly resultTimeoutMs?: number | Readonly<Partial<Record<MoveClass, number>>> | undefined
  /** Told of every cue that was not sent, and why. */
  readonly onDrop?: OnDrop | null | undefined
  /** Told what a running move is doing. */
  readonly onProgress?: OnProgress | null | undefined
  /** Told of every move that a turn announced and never made. */
  readonly onUnkept?: OnUnkept | null | undefined
  /** Asked for a line when a move has shown its effect. */
  readonly onLanded?: OnLanded | null | undefined
  /** What the page shows, if you keep it: `new Mirror(SPEC)`. */
  readonly mirror?: Mirror | null | undefined
  /** The time in milliseconds, for your tests. */
  readonly clock?: (() => number) | undefined
}

type Args = Readonly<Record<string, ArgValue>>
type When = 'now' | 'quiet'

/** A move that was sent and has no result yet. */
interface Flight {
  readonly callRef: string
  readonly move: Move
  /** The arguments of a tool's move, or null for a cue. */
  readonly args: Args | null
  readonly cueArgs: readonly string[]
  readonly sentAt: number
  deadline: number
  phase: Phase | null
  /** Whether `holding` gave it already. */
  held: boolean
  shown: boolean
}

/** A move that is over, remembered for a late result and for an event just behind its result. */
interface Finished {
  readonly flight: Flight
  readonly at: number
  /** Whether it was given up as `unknown`, not answered. */
  readonly expired: boolean
  readonly applied: boolean
  /** Whether a late result for it was handed back. */
  corrected: boolean
  shown: boolean
}

interface Queued {
  readonly move: Move
  readonly args: Args
  readonly when: When
}

/** How often `watch` looks when nothing is due sooner. */
const WATCH_POLL_MS = 250

/**
 * Makes the agent's moves on the page while it talks, and follows each to its result. A brain keeps
 * one per call.
 *
 * ```ts
 * class ShopBrain extends GeminiBrain {
 *   stage = new Stage({ dispatch: a => this.session.dispatch(a), moves: SPEC.moveSet(), mirror: new Mirror(SPEC) })
 *   override respond(session: Session) { return this.stage.cued(super.respond(session)) }
 * }
 * ```
 */
export class Stage {
  /** The moves your brain knows. */
  readonly moves: MoveSet
  /** What the page shows, or null when you keep none. */
  readonly mirror: Mirror | null
  /** The last page that said hello, or null. */
  get hello(): StageHello | null {
    return this.#hello
  }

  readonly #dispatch: StageOptions['dispatch']
  readonly #resolve: Resolve | null
  readonly #backstop: AutoCues | null
  readonly #timeouts: Readonly<Record<MoveClass, number>>
  readonly #onDrop: OnDrop | null
  readonly #onProgress: OnProgress | null
  readonly #onUnkept: OnUnkept | null
  readonly #onLanded: OnLanded | null
  readonly #now: () => number

  #hello: StageHello | null = null
  #minted = 0
  /** Every id that was given out. */
  readonly #refs = new Map<string, Move>()
  /** By their id, the oldest first. */
  readonly #flights = new Map<string, Flight>()
  readonly #finished = new Map<string, Finished>()
  /** The id of the move that others wait for. */
  #running: string | null = null
  #queued: Queued | null = null
  /** The lines that wait to be said, and since when. */
  #lines: { readonly at: number; readonly line: string }[] = []
  /** What the agent may remark on, and when it last did. */
  #reaction: string | null = null
  #reactedAt = -Infinity
  /** This turn: what it said, the moves it made or saw answered, and the first words after each of its cues. */
  #said: string[] = []
  #sent = new Set<string>()
  #cuedAt: string[][] = []

  constructor(options: StageOptions) {
    mustBe(isObject(options), 'Stage: its options', 'an object')
    const { moves, resultTimeoutMs = RESULT_TIMEOUTS_MS } = options
    mustBe(typeof options.dispatch === 'function', 'Stage: dispatch', 'a function')
    mustBe(isListed(moves), 'Stage: moves', 'a MoveSet or a list of moves')
    this.#dispatch = options.dispatch
    this.moves = isMoveSet(moves) ? moves : new MoveSet(moves)
    this.mirror = options.mirror ?? null
    this.#resolve = options.resolve ?? null
    this.#backstop = options.backstop ?? null
    this.#timeouts = typeof resultTimeoutMs === 'number' ? sameForAll(resultTimeoutMs) : withDefaults(resultTimeoutMs)
    this.#onDrop = options.onDrop ?? null
    this.#onProgress = options.onProgress ?? null
    this.#onUnkept = options.onUnkept ?? null
    this.#onLanded = options.onLanded ?? null
    this.#now = options.clock ?? (() => systemClock.now())
  }

  /** The id of the move that others wait for, or null. */
  get busy(): string | null {
    return this.#blocking()?.move.id ?? null
  }

  /** The id of the move that waits for `busy`, or null. */
  get queued(): string | null {
    return this.#queued?.move.id ?? null
  }

  /** Whether `takeLines` has a line. */
  get linesWaiting(): boolean {
    return this.#lines.length > 0
  }

  /**
   * The same speech without its cues, which go to the page. Wrap `respond` with it. When you stop
   * reading, it stops the speech you gave it.
   */
  cued(turn: AsyncIterable<Speech>): AsyncGenerator<Speech, void, void> {
    const source = new SpeechSource(turn)
    return stoppable(this.#cued(source), source)
  }

  async *#cued(source: SpeechSource): AsyncGenerator<Speech, void, void> {
    let unit = 0
    let isOpened = false
    let parser = this.#parser(unit)
    const said = (text: string, cues: readonly RawCue[]): SpeechChunk | null => {
      for (const cue of cues) this.cue(cue)
      if (text === '') return null
      this.#said.push(text)
      return new SpeechChunk(text)
    }
    try {
      for (let step = await source.next(); step.done !== true; step = await source.next()) {
        const speech = step.value
        // By its tag: the speech may come from another copy of this package.
        if (speech.type === 'speechChunk') {
          const chunk = said(...parser.feed(speech.text))
          if (chunk !== null) yield chunk
          continue
        }
        if (speech.type === 'speechStart') {
          if (isOpened) {
            unit++
            this.#said.push('\n')
          }
          isOpened = true
          parser = this.#parser(unit)
        } else {
          const rest = said(...parser.flush())
          if (rest !== null) yield rest
        }
        yield speech
      }
    } finally {
      await source.close()
    }
  }

  #parser(unit: number): CueParser {
    return new CueParser(this.moves.verbs, {
      auto: this.#backstop,
      unit,
      onUnknown: (cue) => this.#drop(cue, 'unknown_verb'),
      // Now, and not when it is sent: a cue that the page will never get leaves its sentence to the backstop.
      check: (cue) => {
        const admitted = this.#admit(cue)
        return admitted === null ? null : { ...cue, resolved: admitted.args }
      },
    })
  }

  #drop(cue: RawCue, why: Dropped): void {
    log.debug(`stage: dropped ${written(cue)} (${why})${cue.auto ? ' (backstop)' : ''} in ${pyRepr(cue.sentence)}`)
    if (this.#onDrop !== null) isStrayPromise(this.#onDrop(cue, why), 'stage: onDrop')
  }

  /** The move of a cue, and the arguments to send. Null when it was dropped. */
  #admit(cue: RawCue): { readonly move: Move; readonly args: readonly string[] } | null {
    const dropped = (why: Dropped): null => {
      this.#drop(cue, why)
      return null
    }
    const move = this.moves.byVerb(cue.verb)
    if (move === undefined) return dropped('unknown_verb')
    if (cue.args.length > move.args.length) return dropped('too_many_args')
    if (cue.resolved !== null) return { move, args: [...cue.resolved] }
    if (this.#resolve === null) return { move, args: [...cue.args] }
    const args = this.#resolve(move, [...cue.args])
    if (isStrayPromise(args, 'stage: resolve')) throw new TypeError('Stage: resolve must return the arguments, not a promise of them')
    return args == null ? dropped('unresolved') : { move, args: [...args] }
  }

  /** Sends one cue. Returns its `callRef`, or null when it was dropped. `cued` does this for you. */
  cue(cue: RawCue): string | null {
    const admitted = this.#admit(cue)
    if (admitted === null) return null
    const { move, args } = admitted
    const { verb, at, before, unit, auto } = cue
    this.#sent.add(move.id)
    const words = auto ? [] : tokens(at).slice(0, 3)
    if (words.length > 0) this.#cuedAt.push(words)
    const { callRef } = this.#launch(move, null, args, CUE_WAIT_MS)
    log.debug(
      `stage: ${callRef} cue ${written(cue)} as ${move.id} ${pyReprValue(args)} at ${pyRepr(at)} before ${before}` +
        `${auto ? ' (backstop)' : ''} in ${pyRepr(cue.sentence)}`,
    )
    this.#toPage(StageCue({ callRef, move: move.id, verb, args, at, before, unit }))
    return callRef
  }

  #launch(move: Move, args: Args | null, cueArgs: readonly string[], waitMs: number): Flight {
    const callRef = `c${++this.#minted}`
    this.#refs.set(callRef, move)
    const sentAt = this.#now()
    const deadline = sentAt + waitMs + this.timeoutMs(move.class)
    const flight: Flight = { callRef, move, args, cueArgs, sentAt, deadline, phase: null, held: false, shown: false }
    this.#flights.set(callRef, flight)
    return flight
  }

  #toPage(action: ActionValue): void {
    isStrayPromise(this.#dispatch(action), 'stage: dispatch')
  }

  /**
   * Makes a move, usually from a tool. Returns its `callRef`, or null when it has to wait for a
   * move that is running; a later one takes its place. Throws `Refused` for the very move that is
   * running or waiting, and a `RangeError` for an id you do not have.
   *
   * With `queue: false` it is always sent at once: for an app that decides itself when moves go.
   */
  send(
    move: string,
    args: Readonly<Record<string, ArgValue>> | null | undefined,
    options: { readonly when?: 'now' | 'quiet' | undefined; readonly queue: false },
  ): string
  send(
    move: string,
    args?: Readonly<Record<string, ArgValue>> | null,
    options?: { readonly when?: 'now' | 'quiet' | undefined; readonly queue?: boolean | undefined },
  ): string | null
  send(
    id: string,
    args?: Readonly<Record<string, ArgValue>> | null,
    options: { readonly when?: 'now' | 'quiet' | undefined; readonly queue?: boolean | undefined } = {},
  ): string | null {
    const { when = 'now', queue = true } = options
    const move = this.moves.get(id)
    if (move === undefined) throw new RangeError(`no move ${pyRepr(id)}`)
    // Asked for in this turn, whatever comes of it.
    this.#sent.add(move.id)
    // A tool's optional argument may be undefined, which JSON would leave out. In Python it is None.
    const given: Args = Object.freeze(Object.fromEntries(Object.entries(args ?? {}).map(([name, value]) => [name, value ?? null])))
    if (!queue || !POLICY[move.class].serial) return this.#send(move, given, when)
    const running = this.#blocking()
    const isSame = (other: { readonly move: Move; readonly args: Args | null }): boolean =>
      other.move.id === move.id && pyEqual(other.args, given)
    if (running !== null && isSame(running)) throw new Refused(move.id, running.callRef, 'running')
    const queued = this.#queued
    if (queued !== null && isSame(queued)) throw new Refused(move.id, null, 'queued')
    if (running === null) {
      if (queued !== null) log.info(`stage: ${move.id} replaces ${queued.move.id}, queued behind a move that timed out`)
      this.#queued = null
      return this.#send(move, given, when)
    }
    if (queued !== null) log.info(`stage: ${move.id} replaces ${queued.move.id} in the queue`)
    log.info(`stage: ${move.id} queued behind ${running.move.id} (${running.callRef})`)
    this.#queued = { move, args: given, when }
    return null
  }

  #send(move: Move, args: Args, when: When): string {
    const { callRef } = this.#launch(move, args, [], 0)
    if (POLICY[move.class].serial) this.#running = callRef
    log.debug(`stage: ${callRef} move ${move.id} ${pyReprValue(args)} (${when})`)
    this.#toPage(StageMove({ callRef, move: move.id, args, when }))
    return callRef
  }

  /**
   * The move that others wait for, unless its time is up. It then blocks nothing, but it stays the running one
   * until `expire` reports it, which also settles the queued one.
   */
  #blocking(): Flight | null {
    const flight = this.#running === null ? undefined : this.#flights.get(this.#running)
    return flight === undefined || flight.deadline <= this.#now() ? null : flight
  }

  /**
   * Takes what the page sent: `stage.handle(StagePageEvents.parse(msg))`. Returns a result for you
   * to tell the model about, what an event changed in the mirror, or where a move is. Null when
   * there is nothing to do, also for null.
   */
  handle(
    event:
      | AppEvent<'stage_result', StageResult>
      | AppEvent<'stage_hello', StageHello>
      | AppEvent<'stage_progress', StageProgress>
      | AppEvent<'stage_event', StageEvent>
      | null,
  ): StageResult | StageProgress | Folded | null {
    try {
      switch (event?.event) {
        case 'stage_event':
          return this.#fold(event.payload)
        case 'stage_hello':
          this.#greet(event.payload)
          return null
        case 'stage_progress':
          return this.#progress(event.payload)
        case 'stage_result':
          return this.#result(event.payload)
        default:
          return null
      }
    } catch (error) {
      log.error(`stage: ${event?.event} could not be handled`, error)
      return null
    }
  }

  #fold(event: StageEvent): Folded | null {
    if (this.mirror === null) {
      log.warning('stage: an event came with no mirror to fold it into')
      log.debug(`stage: ${event.name} came with no mirror to fold it into`)
      return null
    }
    const folded = this.mirror.fold(event)
    if (folded?.ask) {
      this.#reaction = folded.ask
      log.debug(`stage: ${event.name} by the visitor; the agent may speak: ${pyRepr(folded.ask)}`)
    }
    return folded
  }

  #greet(hello: StageHello): void {
    const { contract, runtime, url } = hello
    this.#hello = hello
    if (contract === STAGE_CONTRACT) log.debug(`stage: hello from ${runtime} at ${url}`)
    else {
      log.warning(`stage: the page runs another contract, this brain ${STAGE_CONTRACT}`)
      log.debug(`stage: the page runs contract ${contract} (${runtime}), this brain ${STAGE_CONTRACT}`)
    }
  }

  #progress(event: StageProgress): StageProgress | null {
    const flight = this.#flights.get(event.callRef)
    if (flight === undefined) {
      log.debug(`stage: progress for ${event.callRef} (${event.phase}) not running`)
      return null
    }
    const { callRef, move } = flight
    flight.phase = event.phase
    this.#giveTime(flight)
    const progress = event.move === move.id ? event : { ...event, move: move.id }
    log.info(`stage: ${callRef} ${move.id} ${event.phase} at ${event.ms} ms on the page`)
    try {
      if (this.#onProgress !== null) isStrayPromise(this.#onProgress(progress), 'stage: onProgress')
    } catch (error) {
      log.error('stage: onProgress failed', error)
    }
    return progress
  }

  /** The page is at work on it: its time starts again. */
  #giveTime(flight: Flight): void {
    flight.deadline = Math.max(flight.deadline, this.#now() + this.timeoutMs(flight.move.class))
  }

  #result(event: StageResult): StageResult | null {
    const flight = this.#flights.get(event.callRef)
    if (flight === undefined) return this.#late(event)
    const { callRef, move } = flight
    if (event.move !== move.id) {
      log.info(`stage: ${callRef} answered as another move, minted for ${move.id}`)
      log.debug(`stage: ${callRef} answered as ${event.move}, minted for ${move.id}`)
    }
    const result = event.move === move.id ? event : { ...event, move: move.id }
    if (result.moved) {
      this.#giveTime(flight)
      log.info(`stage: ${callRef} ${move.id} moved on to another page`)
      return result
    }
    logResult(result, this.#now() - flight.sentAt)
    const applied = result.outcome === 'applied'
    if (applied && !flight.shown) {
      try {
        this.#show(flight, { result })
      } catch (error) {
        log.error('stage: onLanded failed', error)
      }
      // `onLanded` may have given the move up, or handled a result for it (issue 310).
      if (this.#flights.get(callRef) !== flight) return this.#late(event)
    }
    const note = this.#land(flight, { landed: applied || result.outcome === 'partial', applied, expired: false })
    if (note === null) return result
    return { ...result, detail: result.detail ? `${result.detail} (${note})` : note }
  }

  /** A result for a move that is over: handed back once, when the move was given up as `unknown`. */
  #late(event: StageResult): StageResult | null {
    this.#prune()
    const { callRef } = event
    const done = this.#finished.get(callRef)
    if (done === undefined) {
      log.info('stage: result for an unknown call; ignored')
      log.debug(`stage: result for ${callRef} (${event.move}) unknown; ignored`)
      return null
    }
    if (!done.expired || done.corrected) {
      log.info(`stage: result for ${callRef} after it was answered; ignored`)
      log.debug(`stage: result for ${callRef} (${event.move}) after it was answered; ignored`)
      return null
    }
    const { id } = done.flight.move
    const result: StageResult = { ...event, move: id, late: true }
    if (result.moved) {
      log.info(`stage: ${callRef} ${id} moved on, after it expired`)
      return result
    }
    done.corrected = true
    logResult(result, null)
    return result
  }

  /** Forgets what the last turn said and did. Needed only after a turn that was cut before `endTurn`. */
  beginTurn(): void {
    this.#said = []
    this.#sent = new Set()
    this.#cuedAt = []
  }

  /** Call it after a turn's tools have run: every move that the turn announced and never made. */
  endTurn(): Unkept[] {
    const kept = new Set(this.#sent)
    for (const { move } of this.#flights.values()) kept.add(move.id)
    if (this.#queued !== null) kept.add(this.#queued.move.id)
    const unkept: Unkept[] = []
    const told = new Set<string>()
    for (const sentence of sentences(this.#said.join(''))) {
      // A question is an offer.
      if (sentence.endsWith('?') || sentence.endsWith('\uff1f')) continue
      const hasCue = this.#hasCue(sentence)
      const claims = [...this.moves].flatMap((move) => {
        const claim = claimOf(move, sentence)
        // A promise heard only by its shape is kept by any cue in its sentence.
        return claim === null || (!claim.isWritten && hasCue) ? [] : [{ move, phrase: claim.phrase }]
      })
      const [first] = claims
      // One sentence is one promise: any of the moves it may mean keeps it.
      if (first === undefined || claims.some(({ move }) => kept.has(move.id)) || told.has(first.move.id)) continue
      const { move, phrase } = first
      told.add(move.id)
      log.debug(`stage: unkept ${move.id}: the turn said ${pyRepr(phrase)} and never sent it, in ${pyRepr(sentence)}`)
      if (this.#onUnkept !== null) isStrayPromise(this.#onUnkept(move, phrase, sentence), 'stage: onUnkept')
      unkept.push({ move, phrase, sentence })
    }
    this.beginTurn()
    return unkept
  }

  /** Whether a cue of this turn stands in the sentence: the words after it are said there. */
  #hasCue(sentence: string): boolean {
    const words = tokens(sentence)
    return this.#cuedAt.some((cued) => words.some((_, i) => cued.every((word, k) => words[i + k] === word)))
  }

  /** Every move whose answer is overdue, as a result with the outcome `unknown`. `watch` calls it. */
  expire(): StageResult[] {
    const now = this.#now()
    return [...this.#flights.values()]
      .filter((flight) => flight.deadline <= now)
      .map((flight) => this.#giveUp(flight, 'the page did not answer in time', 'never answered'))
  }

  /** Stops waiting for one move: its result is `unknown` now. Null when it is not running. */
  abandon(callRef: string, detail?: string | null): StageResult | null {
    const flight = this.#flights.get(callRef)
    if (flight === undefined) {
      log.info(`stage: abandon ${callRef}: not in flight; nothing to do`)
      return null
    }
    return this.#giveUp(flight, detail || 'the app stopped waiting for it', 'abandoned')
  }

  #giveUp(flight: Flight, detail: string, why: string): StageResult {
    const { callRef, move } = flight
    log.warning(`stage: ${callRef} ${move.id} ${why} (last phase ${flight.phase ?? 'none'}); unknown`)
    const note = this.#land(flight, { landed: false, applied: false, expired: true })
    return {
      type: 'stageResult',
      callRef,
      move: move.id,
      outcome: 'unknown',
      detail: note === null ? detail : `${detail} (${note})`,
      refused: [],
      moved: false,
      ms: 0,
      fired: null,
      receivedMs: null,
      queuedMs: null,
      firedMs: null,
      ringedMs: null,
      lagMs: null,
      late: false,
    }
  }

  /**
   * The move is over. If others waited for it, the queued one is sent, or dropped: then this returns what to say
   * about it.
   */
  #land(flight: Flight, how: { readonly landed: boolean; readonly applied: boolean; readonly expired: boolean }): string | null {
    const { callRef, move, shown } = flight
    const { landed, applied, expired } = how
    this.#flights.delete(callRef)
    // An answer in this turn makes true what the turn said about it.
    if (!expired) this.#sent.add(move.id)
    this.#prune()
    this.#finished.set(callRef, { flight, at: this.#now(), expired, applied, corrected: false, shown })
    if (this.#running !== callRef) return null
    this.#running = null
    const queued = this.#queued
    this.#queued = null
    if (queued === null) return null
    if (!landed) {
      log.info(`stage: ${move.id} did not land; the queued ${queued.move.id} is dropped`)
      return `so ${queued.move.id}, asked for while it ran, was not sent`
    }
    log.info(`stage: ${move.id} landed; sending the queued ${queued.move.id}`)
    try {
      this.#send(queued.move, queued.args, queued.when)
    } catch (error) {
      // The result of the move before it still counts (issue 308).
      log.error(`stage: the queued ${queued.move.id} was not sent`, error)
    }
    return null
  }

  #prune(): void {
    const cut = this.#now() - FINISHED_KEEP_MS
    for (const [callRef, { at }] of this.#finished) if (at < cut) this.#finished.delete(callRef)
  }

  /** How long the page has to answer a move of this class. */
  timeoutMs(moveClass: MoveClass): number {
    return this.#timeouts[moveClass]
  }

  /** When the next answer is due, on the clock of this Stage, or null when no move is running. */
  nextDeadlineMs(): number | null {
    let next: number | null = null
    for (const { deadline } of this.#flights.values()) if (next === null || deadline < next) next = deadline
    return next
  }

  /**
   * Calls `onExpired` for every move that the page did not answer in time. Start it once per call, in
   * `onSessionStart`: `session.background(this.stage.watch(…))`. It ends quietly with the call, before
   * `onSessionEnd`, or when `signal` aborts. Started outside a call, it only ends with its `signal`.
   */
  watch(
    onExpired: (result: StageResult) => Promise<void> | void,
    options: {
      /** How often to look, at the least. 250 by default. */
      readonly pollMs?: number | undefined
      readonly signal?: AbortSignal | undefined
      /** How to wait, for your tests. */
      readonly sleep?: ((ms: number) => Promise<void>) | undefined
    } = {},
  ): Promise<void> {
    return handled(this.#watch(onExpired, options))
  }

  async #watch(
    onExpired: (result: StageResult) => Promise<void> | void,
    options: NonNullable<Parameters<Stage['watch']>[1]>,
  ): Promise<void> {
    const signals = [currentCall()?.over?.signal, options.signal].filter((signal) => signal !== undefined)
    const over = AbortSignal.any(signals)
    const { pollMs = WATCH_POLL_MS, sleep = (ms) => sleepOn(systemClock, ms, over) } = options
    try {
      while (!over.aborted) {
        const due = this.nextDeadlineMs()
        await raceAbort(over, sleep(due === null ? pollMs : Math.min(pollMs, Math.max(0, due - this.#now()))))
        for (const result of this.expire()) await raceAbort(over, Promise.resolve(onExpired(result)))
      }
    } catch (error) {
      if (!over.aborted) throw error
    }
  }

  /** Every move that has no result yet, the oldest first. */
  running(): Running[] {
    const now = this.#now()
    return [...this.#flights.values()].map((flight) => runningOf(flight, now))
  }

  /**
   * The moves that change something and have run for longer than `afterMs`, each only once: worth a
   * line from you, so that the caller does not take the silence for a failure.
   */
  holding(afterMs: number = HOLDING_LINE_MS): Running[] {
    const now = this.#now()
    const slow = [...this.#flights.values()].filter(
      ({ held, shown, move, sentAt }) =>
        !held && !shown && (move.class === 'confirmed' || move.class === 'reversible') && now - sentAt >= afterMs,
    )
    for (const flight of slow) flight.held = true
    return slow.map((flight) => runningOf(flight, now))
  }

  /**
   * Says that the page showed the effect of a move, when your own event tells you so. `moves` are
   * the ids it can be the effect of. Returns the line of `onLanded`, or null.
   */
  landed(
    moves: string | Iterable<string>,
    options: {
      /** Your event. `onLanded` gets it. */
      readonly event?: unknown
      /** The one move that it is about. */
      readonly callRef?: string | null | undefined
      /** Whether the event fits what the move asked for. */
      readonly fits?: ((landing: Landing) => boolean) | null | undefined
    } = {},
  ): string | null {
    const { event = null, callRef = null, fits = null } = options
    const ids = new Set(typeof moves === 'string' ? [moves] : moves)
    const now = this.#now()
    const isMeant = (flight: Flight): boolean => {
      if (!ids.has(flight.move.id) || flight.shown || (callRef !== null && flight.callRef !== callRef)) return false
      if (fits === null) return true
      const answer: unknown = fits(landingOf(flight, now, { event }))
      if (isStrayPromise(answer, 'stage: fits')) throw new TypeError('Stage.landed: fits must return a boolean, not a promise of one')
      return Boolean(answer)
    }
    // The page may send a result a moment before the event that shows it.
    const justLanded = [...this.#finished.values()].filter(({ applied, at }) => applied && now - at <= LANDED_AFTER_RESULT_MS)
    let newest: Flight | null = null
    for (const flight of [...this.#flights.values(), ...justLanded.map((done) => done.flight)]) {
      if (isMeant(flight) && (newest === null || flight.sentAt > newest.sentAt)) newest = flight
    }
    if (newest === null) return null
    const line = this.#show(newest, { event })
    const done = this.#finished.get(newest.callRef)
    if (done !== undefined) done.shown = true
    return line
  }

  /**
   * The effect of the move is on the page: asks for its line. A result alone shows it only when there is a line.
   */
  #show(flight: Flight, by: { readonly result: StageResult } | { readonly event: unknown }): string | null {
    const { callRef, move, sentAt } = flight
    const now = this.#now()
    if ('event' in by) {
      flight.shown = true
      log.info(`stage: ${callRef} ${move.id} shown on the page at ${wholeMs(now - sentAt)} ms (${pyTypeName(by.event)})`)
    }
    if (this.#onLanded === null) return null
    const line = this.#onLanded(landingOf(flight, now, by))
    if (isStrayPromise(line, 'stage: onLanded') || !line) return null
    flight.shown = true
    log.debug(`stage: ${callRef} ${move.id} landing line ${pyRepr(line)}`)
    this.#lines.push({ at: now, line })
    // `onLanded` may have given up its own move: its line is said all the same, so nobody may tell the landing again.
    const done = this.#finished.get(callRef)
    if (done !== undefined) done.shown = true
    return line
  }

  /** Whether the page has shown the effect of this move. */
  shown(callRef: string): boolean {
    return (this.#flights.get(callRef) ?? this.#finished.get(callRef))?.shown ?? false
  }

  /** The move that a `callRef` stands for, or undefined. */
  moveOf(callRef: string): Move | undefined {
    return this.#refs.get(callRef)
  }

  /** The lines of `onLanded` that wait to be said. Say them first in the next turn. */
  takeLines(): string[] {
    const cut = this.#now() - LANDING_LINE_KEEP_MS
    const fresh = this.#lines.filter(({ at }) => at >= cut)
    const old = this.#lines.length - fresh.length
    if (old > 0) log.info(`stage: ${old} landing line(s) too old to say`)
    this.#lines = []
    return fresh.map(({ line }) => line)
  }

  /** What the agent may remark on now, as an instruction for the model, or null. */
  reaction(): string | null {
    return this.#reaction === null || this.#now() - this.#reactedAt < REACT_GAP_MS ? null : this.#reaction
  }

  /** The same, and marks it as said. */
  takeReaction(): string | null {
    const ask = this.reaction()
    if (ask !== null) {
      this.#reaction = null
      this.#reactedAt = this.#now()
    }
    return ask
  }

  /** The visitor said something, so there is nothing more to remark on. */
  visitorSpoke(): void {
    this.#reaction = null
  }
}

/** A set of the caller's stays theirs: a move that they add later counts. It may come from another copy of the package. */
const isMoveSet = (moves: Iterable<Move>): moves is MoveSet =>
  typeof (moves as Partial<MoveSet>).byVerb === 'function' && typeof (moves as Partial<MoveSet>).get === 'function'

const sameForAll = (ms: number): Record<MoveClass, number> => ({ look: ms, navigate: ms, reversible: ms, confirmed: ms })

const withDefaults = (given: Readonly<Partial<Record<MoveClass, number>>>): Record<MoveClass, number> => ({
  look: given.look ?? RESULT_TIMEOUTS_MS.look,
  navigate: given.navigate ?? RESULT_TIMEOUTS_MS.navigate,
  reversible: given.reversible ?? RESULT_TIMEOUTS_MS.reversible,
  confirmed: given.confirmed ?? RESULT_TIMEOUTS_MS.confirmed,
})

const runningOf = ({ move, callRef, phase, sentAt, shown }: Flight, now: number): Running => ({
  move,
  callRef,
  phase,
  elapsedMs: now - sentAt,
  shown,
})

const landingOf = (
  { move, callRef, args, cueArgs, sentAt }: Flight,
  now: number,
  by: { readonly result?: StageResult; readonly event?: unknown },
): Landing => ({ move, callRef, elapsedMs: now - sentAt, result: by.result ?? null, event: by.event ?? null, args, cueArgs })

/** What in the sentence claims the move, and whether it is one of its `claims`, or only has the shape of a promise. */
function claimOf(move: Move, sentence: string): { readonly phrase: string; readonly isWritten: boolean } | null {
  const claim = move.claims.find((each) => claimIn(each, sentence))
  if (claim !== undefined) return { phrase: claim, isWritten: true }
  const phrase = promiseIn(move.objects, sentence)
  return phrase === null ? null : { phrase, isWritten: false }
}

/** A cue as the model wrote it. */
const written = ({ verb, args }: RawCue): string => (args.length > 0 ? `{${verb}: ${args.join(' | ')}}` : `{${verb}}`)

function logResult(result: StageResult, tookMs: number | null): void {
  const { callRef, move, outcome, detail, refused, fired } = result
  const times = Object.entries({
    received: result.receivedMs,
    queued: result.queuedMs,
    fired: result.firedMs,
    ringed: result.ringedMs,
    lag: result.lagMs,
  }).flatMap(([name, ms]) => (ms === null ? [] : [`${name} ${ms}`]))
  const told = (names: string): string =>
    `stage: ${callRef} ${move} -> ${outcome}${result.late ? ' (late)' : ''}${detail ? `: ${detail}` : ''}` +
    (refused.length > 0 ? ` refused ${names}` : '') +
    ` [${result.ms} ms acting${fired === null ? '' : `; ${fired}`}` +
    (times.length > 0 ? `; ${times.join(', ')} ms` : '') +
    `${tookMs === null ? '' : `; sent to answered ${wholeMs(tookMs)} ms`}]`
  // The detail and the names of the refused arguments are the page's own words.
  if (!detail) log.info(told('arguments'))
  if (detail || refused.length > 0) log.debug(told(pyReprValue(refused.map(({ arg }) => arg))))
}

/** As Python's `:.0f` writes it: a half goes to the even number. */
function wholeMs(ms: number): string {
  const below = Math.floor(ms)
  const isUp = ms - below === 0.5 ? below % 2 !== 0 : ms - below > 0.5
  const whole = isUp ? below + 1 : below
  // Python keeps the sign of a time that went back by less than half a millisecond.
  return whole === 0 && ms < 0 ? '-0' : String(whole)
}

/** What Python's `type(value).__name__` says for the same value. */
function pyTypeName(value: unknown): string {
  if (value === null || value === undefined) return 'NoneType'
  if (typeof value === 'string') return 'str'
  if (typeof value === 'boolean') return 'bool'
  if (typeof value === 'number') return Number.isInteger(value) ? 'int' : 'float'
  if (Array.isArray(value)) return 'list'
  // The name of its class. A field `constructor` of the value itself is the page's own word.
  const name = attempt<unknown>(() => {
    const kind: unknown = (Object.getPrototypeOf(value) as { constructor?: unknown } | null)?.constructor
    return typeof kind === 'function' ? kind.name : undefined
  }, undefined)
  return typeof name === 'string' && name !== '' && name !== 'Object' ? name : 'dict'
}
