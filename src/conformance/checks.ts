/** What every brain must do, one function each. They look at what the driver recorded, and throw a `ConformanceError`. */
import { isDeepStrictEqual } from 'node:util'
import { attempt } from '../internal/safe-text.ts'
import { GREETING_TURN, type SpeechObs, type Turn, type VoqalizeDriver } from './driver.ts'
import { ConformanceError } from './errors.ts'
import type { RecordedMessage } from './reference.ts'

export function require(isGood: boolean, message: string): asserts isGood {
  if (!isGood) throw new ConformanceError(message)
}

/** A value for a message, as JSON. */
export const show = (value: unknown): string => attempt(() => JSON.stringify(value) ?? String(value), String(value))

const same = isDeepStrictEqual

// ─── Speech ──────────────────────────────────────────────────────────────────

/** Every piece of speech that the brain began, it ended. */
export function checkBracketsClosed(turn: Turn): void {
  for (const unit of turn.units) {
    require(
      unit.ended,
      `turn ${turn.turnId} unit ${unit.speechId}: bracket opened (SpeechStart) but never closed `
        + '(SpeechEnd) — one-bracket-per-unit violated',
    )
  }
}

/** The ids of speech go up, in the whole call. */
export function checkSpeechIdsMonotonic(turn: Turn): void {
  const ids = turn.units.map((unit) => unit.speechId)
  require(
    ids.every((id, i) => i === 0 || id > ids[i - 1]!),
    `turn ${turn.turnId}: speech ids ${show(ids)} are not strictly increasing / unique`,
  )
  require(ids.length === 0 || ids[0]! >= 1, `turn ${turn.turnId}: first speech id ${ids[0]} < 1`)
}

/** The brain's speech names the turn that it answers. */
export function checkBoundToTurn(driver: VoqalizeDriver, turn: Turn): void {
  require(driver.turns.has(turn.turnId), `no speech observed bound to turn ${turn.turnId}`)
}

export function checkCompleted(turn: Turn): void {
  require(
    turn.completed,
    `turn ${turn.turnId}: the brain opened no bracket, or left one open — a clean turn answers and closes what it opened`,
  )
}

export function checkSpoke(turn: Turn): void {
  require(turn.units.some((unit) => unit.spoke), `turn ${turn.turnId}: brain produced no LLM text`)
}

/** The start of the call is turn 1, and the opening line answers it. */
export function checkGreeting(turn: Turn | null): void {
  require(turn !== null, 'brain did not greet on session start')
  require(turn.turnId === GREETING_TURN, `greeting bound to turn ${turn.turnId}, must be ${GREETING_TURN}`)
  checkSpoke(turn)
  checkBracketsClosed(turn)
}

/** The brain speaks only in the turns that Voqalize opened. */
export function checkNoUnsolicitedTurns(driver: VoqalizeDriver, opened: readonly number[]): void {
  const allowed = [...new Set([GREETING_TURN, ...opened])].sort((a, b) => a - b)
  const extra = [...driver.turns.keys()].filter((id) => !allowed.includes(id)).sort((a, b) => a - b)
  require(
    extra.length === 0,
    `brain produced output for turns ${show(extra)} that Voqalize never opened (opened=${show(allowed)}) — `
      + 'no proactive brain speech allowed',
  )
}

// ─── Interruptions ───────────────────────────────────────────────────────────

/** An interruption goes one way. The brain does not answer it. */
export function checkWatermarkNotEchoed(driver: VoqalizeDriver): void {
  require(
    !driver.log.some(({ frame }) => frame.frame === 'InterruptionFrame'),
    'brain echoed InterruptionFrame — the watermark is V→B only',
  )
}

/** The brain said this in the turn. */
export const said = (driver: VoqalizeDriver, turnId: number, text: string): SpeechObs | undefined =>
  driver.turns.get(turnId)?.units.find((unit) => unit.text.includes(text))

/** The brain stops when it is interrupted. */
export function checkNoSpeechAfterBargeIn(driver: VoqalizeDriver, turn: Turn, forbidden: string): void {
  const unit = said(driver, turn.turnId, forbidden)
  require(
    unit === undefined,
    `turn ${turn.turnId} unit ${unit?.speechId}: emitted post-barge-in text ${show(forbidden)} — brain kept speaking after cancel`,
  )
}

// ─── What the reference brain recorded ───────────────────────────────────────

export type State = Readonly<Record<string, unknown>>

const isObject = (value: unknown): value is State => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The field of this name, or null when it is not there. Whatever a brain sent, a report must be able to say. */
export function field(value: unknown, name: string): unknown {
  require(isObject(value), `reference brain state has ${show(value)} where an object must be`)
  return Object.hasOwn(value, name) ? value[name] : null
}

/** The list of this name in the brain's state. */
export function listIn(state: unknown, name: string): readonly unknown[] {
  const list = field(state, name)
  require(Array.isArray(list), `reference brain state has no '${name}' list to inspect`)
  return list
}

/** The whole conversation is this, in this order. */
export function checkConversationSequence(state: State, expected: readonly RecordedMessage[]): void {
  const got = listIn(state, 'messages').map((message) => ({ role: field(message, 'role'), content: field(message, 'content') }))
  require(
    same(got, expected),
    `committed conversation does not match heard-truth\n  got:      ${show(got)}\n  expected: ${show(expected)}`,
  )
}

/** The conversation ends with these. */
export function checkConversationHeard(state: State, expected: readonly RecordedMessage[]): void {
  const tail = listIn(state, 'messages').slice(-expected.length)
  require(
    same(tail, expected),
    `committed conversation tail ${show(tail)} != expected ${show(expected)} — heard-truth not recorded correctly`,
  )
}

export { same }
