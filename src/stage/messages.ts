import type { ActionValue } from '../actions.ts'
import { AppEvents, defineEvent, type EventDefinition } from '../app-events.ts'
import { pyRepr } from '../internal/py-repr.ts'
import { byDefault, integer, listOf, object, oneOf, orNull, record, schemaOf, text, yesOrNo } from './message-schema.ts'

/** The version of these messages. A page and a brain that disagree on it say so at hello. */
export const STAGE_CONTRACT = 1

/** How a move ended. `unknown`: the page never answered. */
export type Outcome = 'applied' | 'partial' | 'refused' | 'failed' | 'undone' | 'unknown'

/**
 * What set a move off: its words (`anchor`, or `fuzzy` when most of them were heard), the clock,
 * the end of the speech, or a tool, at once (`now`) or when the voice was quiet (`quiet`).
 */
export type Fired = 'anchor' | 'fuzzy' | 'clock' | 'end' | 'now' | 'quiet'

/** What a move is doing before its result comes. */
export type Phase = 'queued' | 'loading' | 'waiting_site' | 'ringing' | 'acting' | 'confirming'

/** Who did something on the page: the person, or the agent through a move. */
export type By = 'visitor' | 'agent'

/** A move written inside the reply, for the page to make when the voice reaches its words. */
export interface StageCue extends ActionValue {
  /** The id of this one move. Its result carries it. */
  readonly callRef: string
  /** The move's id, such as `'core.show'`. */
  readonly move: string
  /** The word that the model wrote. */
  readonly verb: string
  /** Its arguments, as the page knows them. */
  readonly args: readonly string[]
  /** The words that follow it. Empty at the end of the reply: it then happens when the voice stops. */
  readonly at: string
  /** How many characters are spoken before it. */
  readonly before: number
  /** Which piece of speech of the turn it is in, from 0. */
  readonly unit: number
}

/** Makes one. `Stage` does this for you. */
export function StageCue(fields: {
  readonly callRef: string
  readonly move: string
  readonly verb: string
  readonly args: readonly string[]
  readonly at: string
  readonly before: number
  readonly unit?: number | undefined
}): StageCue {
  const { callRef, move, verb, at, before, unit = 0 } = fields
  for (const [name, value] of Object.entries({ callRef, move, verb, at })) {
    if (typeof value !== 'string') throw new TypeError(`StageCue: ${name} must be text`)
  }
  for (const [name, value] of Object.entries({ before, unit })) {
    if (!Number.isSafeInteger(value)) throw new TypeError(`StageCue: ${name} must be a whole number`)
  }
  if (!isTexts(fields.args)) throw new TypeError('StageCue: args must be a list of text')
  const args = Object.freeze([...fields.args])
  const payload = Object.freeze({ call_ref: callRef, move, verb, args, at, before, unit })
  return Object.freeze({ type: 'action', command: 'stage_cue', payload, callRef, move, verb, args, at, before, unit })
}

const isTexts = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')

/** A move that a tool made. */
export interface StageMove extends ActionValue {
  /** The id of this one move. Its result carries it. */
  readonly callRef: string
  /** The move's id. */
  readonly move: string
  /** Its arguments, by name. */
  readonly args: Readonly<Record<string, string | number | boolean | readonly string[] | null>>
  /** `quiet` waits until the voice has finished. */
  readonly when: 'now' | 'quiet'
}

/** Makes one. `Stage.send` does this for you. */
export function StageMove(fields: {
  readonly callRef: string
  readonly move: string
  readonly args: Readonly<Record<string, string | number | boolean | readonly string[] | null>>
  readonly when?: 'now' | 'quiet' | undefined
}): StageMove {
  const { callRef, move, when = 'now' } = fields
  for (const [name, value] of Object.entries({ callRef, move })) {
    if (typeof value !== 'string') throw new TypeError(`StageMove: ${name} must be text`)
  }
  if (when !== 'now' && when !== 'quiet') throw new TypeError("StageMove: when must be 'now' or 'quiet'")
  for (const [name, value] of Object.entries(fields.args)) {
    // A number that JSON cannot hold would reach the page as null.
    const fits = value === null || typeof value === 'boolean' || typeof value === 'string' || Number.isFinite(value) || isTexts(value)
    if (!fits) throw new TypeError(`StageMove: the argument ${pyRepr(name)} must be text, a number, a boolean, a list of text or null`)
  }
  const args = Object.freeze(Object.fromEntries(Object.entries(fields.args).map(([name, value]) =>
    [name, isTexts(value) ? Object.freeze([...value]) : value])))
  const payload = Object.freeze({ call_ref: callRef, move, args, when })
  return Object.freeze({ type: 'action', command: 'stage_move', payload, callRef, move, args, when })
}

/** An argument that the page could not use. */
export interface Refusal {
  /** The argument's name. */
  readonly arg: string
  readonly why: string
  /** What the page has instead. */
  readonly options: readonly string[]
}

/** How one move ended. There is one for every move. */
export interface StageResult {
  /** Says what this is, among what `Stage.handle` returns. */
  readonly type: 'stageResult'
  /** The move that this is about. */
  readonly callRef: string
  /** The move's id. */
  readonly move: string
  readonly outcome: Outcome
  /** What the page did, in words that the model can repeat, or null. */
  readonly detail: string | null
  /** The arguments it could not use. */
  readonly refused: readonly Refusal[]
  /** The move went on to another page, which will finish it and report again. */
  readonly moved: boolean
  /** How long the move itself took. */
  readonly ms: number
  /** What set it off, or null when the page does not say. */
  readonly fired: Fired | null
  /** From the page getting the move to this result. This and the times below are null if unknown. */
  readonly receivedMs: number | null
  /** From the page getting the move until its words were heard. */
  readonly queuedMs: number | null
  /** From the page getting the move until it began. */
  readonly firedMs: number | null
  /** From the page getting the move until it ringed its target. Null when it ringed nothing. */
  readonly ringedMs: number | null
  /** How far the screen ran behind the voice. */
  readonly lagMs: number | null
  /** It came after the move had already been reported `unknown`, and corrects that. */
  readonly late: boolean
}

/** What a move is doing. Never its end. */
export interface StageProgress {
  /** Says what this is, among what `Stage.handle` returns. */
  readonly type: 'stageProgress'
  /** The move that this is about. */
  readonly callRef: string
  /** The move's id. */
  readonly move: string
  readonly phase: Phase
  /** How long ago the page got the move. */
  readonly ms: number
}

/** A page that runs Stage says what it is, whenever it connects or loads. */
export interface StageHello {
  /** The name and version of its runtime. */
  readonly runtime: string
  /** Its `STAGE_CONTRACT`. */
  readonly contract: number
  /** Its address, without the query, or empty. */
  readonly url: string
  /** Its title, or empty. */
  readonly title: string
}

/** Something that happened on the page, as the app's Stage Spec declares it. */
export interface StageEvent {
  /** The event's id in the spec. */
  readonly name: string
  /** Who did it. */
  readonly by: By
  /** The slice's new value, or the fields that changed. */
  readonly data: Readonly<Record<string, unknown>>
  /** The move that caused it, or null. */
  readonly callRef: string | null
}

const millisOrNull = orNull(integer)

const RESULT = object({
  call_ref: text,
  move: text,
  outcome: oneOf('applied', 'partial', 'refused', 'failed', 'undone', 'unknown'),
  detail: orNull(text),
  refused: byDefault(listOf(object({ arg: text, why: text, options: byDefault(listOf(text), () => []) })), () => []),
  moved: byDefault(yesOrNo, () => false),
  ms: byDefault(integer, () => 0),
  fired: orNull(oneOf('anchor', 'fuzzy', 'clock', 'end', 'now', 'quiet')),
  received_ms: millisOrNull,
  queued_ms: millisOrNull,
  fired_ms: millisOrNull,
  ringed_ms: millisOrNull,
  lag_ms: millisOrNull,
  late: byDefault(yesOrNo, () => false),
})

const PROGRESS = object({
  call_ref: text,
  move: text,
  phase: oneOf('queued', 'loading', 'waiting_site', 'ringing', 'acting', 'confirming'),
  ms: byDefault(integer, () => 0),
})

const HELLO = object({
  runtime: text,
  contract: integer,
  url: byDefault(text, () => ''),
  title: byDefault(text, () => ''),
})

const EVENT = object({
  name: text,
  by: byDefault<By>(oneOf('visitor', 'agent'), () => 'visitor'),
  data: byDefault(record, () => ({})),
  call_ref: orNull(text),
})

/**
 * Everything that a page running Stage sends. In `onRtvi`:
 * `this.stage.handle(StagePageEvents.parse(msg))`.
 */
export const StagePageEvents: AppEvents<
  readonly [
    EventDefinition<'stage_result', StageResult>,
    EventDefinition<'stage_hello', StageHello>,
    EventDefinition<'stage_progress', StageProgress>,
    EventDefinition<'stage_event', StageEvent>,
  ]
> = new AppEvents(
  defineEvent('stage_result', schemaOf(RESULT, (read): StageResult => ({ type: 'stageResult', ...read }))),
  defineEvent('stage_hello', schemaOf(HELLO, (read): StageHello => read)),
  defineEvent('stage_progress', schemaOf(PROGRESS, (read): StageProgress => ({ type: 'stageProgress', ...read }))),
  defineEvent('stage_event', schemaOf(EVENT, (read): StageEvent => read)),
)
