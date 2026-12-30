import type { ActionValue } from '../actions.ts'
import type { AppEvent } from '../app-events.ts'
import type { Speech } from '../events.ts'
import { notImplemented } from '../internal/not-implemented.ts'
import type { AutoCues, RawCue } from './cues.ts'
import type { Phase, StageEvent, StageHello, StageProgress, StageResult } from './messages.ts'
import type { Folded, Mirror } from './mirror.ts'
import type { Move, MoveSet } from './moves.ts'
import type { MoveClass } from './policy.ts'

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
export const RESULT_TIMEOUTS_MS: Readonly<Record<MoveClass, number>> = {
  look: 10_000,
  navigate: 25_000,
  reversible: 20_000,
  confirmed: 30_000,
}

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
  readonly hello: StageHello | null

  constructor(_options: StageOptions) {
    notImplemented('Stage', 2)
  }

  /** The id of the move that others wait for, or null. */
  get busy(): string | null {
    return notImplemented('Stage.busy', 2)
  }

  /** The id of the move that waits for `busy`, or null. */
  get queued(): string | null {
    return notImplemented('Stage.queued', 2)
  }

  /** Whether `takeLines` has a line. */
  get linesWaiting(): boolean {
    return notImplemented('Stage.linesWaiting', 2)
  }

  /**
   * The same speech without its cues, which go to the page. Wrap `respond` with it. When you stop
   * reading, it stops the speech you gave it.
   */
  cued(_turn: AsyncIterable<Speech>): AsyncGenerator<Speech, void, void> {
    return notImplemented('Stage.cued', 2)
  }

  /** Sends one cue. Returns its `callRef`, or null when it was dropped. `cued` does this for you. */
  cue(_cue: RawCue): string | null {
    return notImplemented('Stage.cue', 2)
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
    _move: string,
    _args?: Readonly<Record<string, ArgValue>> | null,
    _options?: { readonly when?: 'now' | 'quiet' | undefined; readonly queue?: boolean | undefined },
  ): string | null {
    return notImplemented('Stage.send', 2)
  }

  /**
   * Takes what the page sent: `stage.handle(StagePageEvents.parse(msg))`. Returns a result for you
   * to tell the model about, what an event changed in the mirror, or where a move is. Null when
   * there is nothing to do, also for null.
   */
  handle(
    _event:
      | AppEvent<'stage_result', StageResult>
      | AppEvent<'stage_hello', StageHello>
      | AppEvent<'stage_progress', StageProgress>
      | AppEvent<'stage_event', StageEvent>
      | null,
  ): StageResult | StageProgress | Folded | null {
    return notImplemented('Stage.handle', 2)
  }

  /** Forgets what the last turn said and did. Needed only after a turn that was cut before `endTurn`. */
  beginTurn(): void {
    notImplemented('Stage.beginTurn', 2)
  }

  /** Call it after a turn's tools have run: every move that the turn announced and never made. */
  endTurn(): Unkept[] {
    return notImplemented('Stage.endTurn', 2)
  }

  /** Every move whose answer is overdue, as a result with the outcome `unknown`. `watch` calls it. */
  expire(): StageResult[] {
    return notImplemented('Stage.expire', 2)
  }

  /** Stops waiting for one move: its result is `unknown` now. Null when it is not running. */
  abandon(_callRef: string, _detail?: string | null): StageResult | null {
    return notImplemented('Stage.abandon', 2)
  }

  /** How long the page has to answer a move of this class. */
  timeoutMs(_moveClass: MoveClass): number {
    return notImplemented('Stage.timeoutMs', 2)
  }

  /** When the next answer is due, on the clock of this Stage, or null when no move is running. */
  nextDeadlineMs(): number | null {
    return notImplemented('Stage.nextDeadlineMs', 2)
  }

  /**
   * Calls `onExpired` for every move that the page did not answer in time, until `signal` aborts.
   * Start it once per call: `session.background(this.stage.watch(…, { signal }))`.
   */
  watch(
    _onExpired: (result: StageResult) => Promise<void> | void,
    _options: {
      /** How often to look, at the least. 250 by default. */
      readonly pollMs?: number | undefined
      readonly signal?: AbortSignal | undefined
      /** How to wait, for your tests. */
      readonly sleep?: ((ms: number) => Promise<void>) | undefined
    } = {},
  ): Promise<void> {
    return notImplemented('Stage.watch', 2)
  }

  /** Every move that has no result yet, the oldest first. */
  running(): Running[] {
    return notImplemented('Stage.running', 2)
  }

  /**
   * The moves that change something and have run for longer than `afterMs`, each only once: worth a
   * line from you, so that the caller does not take the silence for a failure.
   */
  holding(_afterMs: number = HOLDING_LINE_MS): Running[] {
    return notImplemented('Stage.holding', 2)
  }

  /**
   * Says that the page showed the effect of a move, when your own event tells you so. `moves` are
   * the ids it can be the effect of. Returns the line of `onLanded`, or null.
   */
  landed(
    _moves: string | Iterable<string>,
    _options: {
      /** Your event. `onLanded` gets it. */
      readonly event?: unknown
      /** The one move that it is about. */
      readonly callRef?: string | null | undefined
      /** Whether the event fits what the move asked for. */
      readonly fits?: ((landing: Landing) => boolean) | null | undefined
    } = {},
  ): string | null {
    return notImplemented('Stage.landed', 2)
  }

  /** Whether the page has shown the effect of this move. */
  shown(_callRef: string): boolean {
    return notImplemented('Stage.shown', 2)
  }

  /** The move that a `callRef` stands for, or undefined. */
  moveOf(_callRef: string): Move | undefined {
    return notImplemented('Stage.moveOf', 2)
  }

  /** The lines of `onLanded` that wait to be said. Say them first in the next turn. */
  takeLines(): string[] {
    return notImplemented('Stage.takeLines', 2)
  }

  /** What the agent may remark on now, as an instruction for the model, or null. */
  reaction(): string | null {
    return notImplemented('Stage.reaction', 2)
  }

  /** The same, and marks it as said. */
  takeReaction(): string | null {
    return notImplemented('Stage.takeReaction', 2)
  }

  /** The visitor said something, so there is nothing more to remark on. */
  visitorSpoke(): void {
    notImplemented('Stage.visitorSpoke', 2)
  }
}
