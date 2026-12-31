import { SpeechChunk, SpeechStart } from '../events.ts'
import { currentCall, type SentSpeech } from '../internal/context.ts'
import { stopped } from './live-turn.ts'
import type { Unit } from './unit.ts'

/*
 * Which unit a finalize is for, and what stays of a unit that gets none. A `respond` of the customer may hold our
 * speech back, drop it, join it or make it anew.
 *
 * - The speech that went out first is reported first, as in Python, but each call has a queue of its own (approved
 *   difference A2). A customer may take the start of one unit and send another before it.
 * - A start that the customer made stands for ours: for the unit whose words are in it, and when that is not known, for
 *   the first unit without a start that was open by then, as in Python.
 * - Whose words they are: our own chunks tell for certain, and else the same letters do. The time does not: a customer
 *   may read ahead, and the next unit then gives words while this one is spoken.
 * - A line that the model does not learn of has no speech with words of an answer in it: what was heard would be lost
 *   with the line. The answer has it, and gets all that was heard, as in Python.
 * - Another speech with words of a unit that has its start already belongs to that unit too.
 * - A unit whose start went out, or one that stands for it, is as in Python: the model's text stays until the finalize
 *   puts what was heard there.
 * - Any other waits for no finalize (A1). From the end of the turn it keeps only what went out: our chunks of it, and
 *   those that the customer made after its first and before the first of another unit. If nothing went, it leaves.
 * - Until the turn ends nobody can tell what is held from what was dropped, so another request in the same turn shows
 *   both, as in Python.
 */

/** The speech of one call. */
interface CallSpeech<Message> {
  /** What waits for a finalize, in the order in which it opened. */
  readonly queue: Waiting<Message>[]
  /** By its id, further speech with words of a unit that has its start already. */
  readonly further: Map<number, Unit<Message>>
}

/** The speech of one turn. */
export interface TurnSpeech<Message> {
  /** What this turn has sent. Null when no session of ours runs it. */
  readonly sent: SentSpeech | null
  readonly opened: Waiting<Message>[]
  readonly call: CallSpeech<Message>
  /** Whose words a chunk of ours holds. */
  readonly speaker: WeakMap<object, Unit<Message>>
  /** Each unit that gave words, how many chunks had been sent by its first, and the letters of all its words. */
  readonly givers: { readonly unit: Unit<Message>; readonly at: number; letters: string }[]
  /** The last answer of `started`, and what had happened by then: many reports may come after the turn. */
  known: { readonly by: string; readonly started: Started<Message>; readonly guessed: ReadonlySet<number> } | null
}

/** A unit that opened speech and whose finalize has not come. */
interface Waiting<Message> {
  readonly unit: Unit<Message>
  /** The start that we yield. The SDK writes an id into it when it goes out. */
  readonly start: SpeechStart
  readonly turn: TurnSpeech<Message>
  /** How many starts this turn had sent when we yielded this one. */
  readonly startsBefore: number
  /** The speech whose finalize it took. Null until then. */
  finalized: number | null
}

/** The units whose start went out, or one that stands for it, with its id. */
type Started<Message> = ReadonlyMap<Waiting<Message>, number>

/** Stands for the call when the brain is used without one. */
const NO_CALL = {}

export class Awaiting<Message> {
  /** By the call, and gone with it: nothing here keeps a call or its units. */
  readonly #calls = new WeakMap<object, CallSpeech<Message>>()
  readonly #turns = new WeakMap<object, TurnSpeech<Message>>()
  readonly #keep: (unit: Unit<Message>, sent: string) => void

  /** `keep` is told, when a turn ends, of each unit whose start did not go out, with the words that did. */
  constructor(keep: (unit: Unit<Message>, sent: string) => void) {
    this.#keep = keep
  }

  /** The speech of the turn that runs. Read it when a generator begins. Throws when the turn is over. */
  turn(): TurnSpeech<Message> {
    const call = currentCall()
    const signal = call?.turn?.signal
    if (signal?.aborted === true) throw stopped(signal)
    const sent = signal === undefined ? null : (call?.sent ?? null)
    const known = sent === null ? undefined : this.#turns.get(sent)
    if (known !== undefined) return known
    const turn: TurnSpeech<Message> = { sent, opened: [], call: this.#call(), speaker: new WeakMap(), givers: [], known: null }
    if (sent === null) return turn
    this.#turns.set(sent, turn)
    // The signal also aborts when a turn ends by itself, after the last thing it yields.
    signal!.addEventListener('abort', () => this.#end(turn))
    return turn
  }

  /** The start of a unit, to be yielded once. */
  *open(turn: TurnSpeech<Message>, unit: Unit<Message>): Generator<SpeechStart, void, void> {
    const waiting = { unit, start: new SpeechStart(), turn, startsBefore: turn.sent?.starts.length ?? 0, finalized: null }
    // Before the yield: the turn may be cut there.
    if (turn.sent !== null) {
      turn.opened.push(waiting)
      turn.call.queue.push(waiting)
    }
    yield waiting.start
    // Without a session of ours, going on after the yield is all that says that somebody took it.
    if (turn.sent === null) turn.call.queue.push(waiting)
  }

  /** Words of a unit that is open, to be yielded. */
  words({ sent, speaker, givers }: TurnSpeech<Message>, unit: Unit<Message>, text: string): SpeechChunk {
    const chunk = new SpeechChunk(text)
    speaker.set(chunk, unit)
    if (sent === null) return chunk
    const giver = givers.findLast((one) => one.unit === unit)
    if (giver === undefined) givers.push({ unit, at: sent.words.length, letters: lettersOf(text) })
    else giver.letters += lettersOf(text)
    return chunk
  }

  /**
   * The unit that a finalize of the running call is for, which then waits no more. Undefined when there is none.
   * It is the one whose speech went out first, whatever the id says, as in Python. Only further speech of a unit that
   * had its finalize is known by its id: it must not take what waits.
   */
  next(speechId: number): Unit<Message> | undefined {
    const { queue, further } = this.#call()
    let found: { waiting: Waiting<Message>; id: number | null } | null = null
    for (const waiting of queue) {
      // Without a session of ours there are no ids, and all that is in the queue went out in that order.
      const id = waiting.turn.sent === null ? null : started(waiting.turn).get(waiting)
      if (id === undefined) continue
      if (found === null || (id ?? 0) < (found.id ?? 0)) found = { waiting, id }
    }
    const owner = further.get(speechId)
    // With nothing heard before, its text is gone from the conversation, and nothing can be added to it.
    if (owner !== undefined && owner.heard !== null) return owner.heard === '' ? undefined : owner
    if (found === null) return undefined
    found.waiting.finalized = found.id
    queue.splice(queue.indexOf(found.waiting), 1)
    return found.waiting.unit
  }

  #call(): CallSpeech<Message> {
    const key = currentCall()?.over ?? NO_CALL
    const known = this.#calls.get(key)
    if (known !== undefined) return known
    const call: CallSpeech<Message> = { queue: [], further: new Map() }
    this.#calls.set(key, call)
    return call
  }

  #end(turn: TurnSpeech<Message>): void {
    const { opened, speaker, call: { queue } } = turn
    const starts = started(turn)
    const rest = opened.filter((waiting) => !starts.has(waiting))
    if (rest.length === 0) return
    const { words } = turn.sent!
    // Of a speech whose words nobody knows, the unit that it stands for has all. If that is a line that is not remembered,
    // the first answer that waits by then keeps what went out: it may be in there too. In any other, words that we do not know
    // are of the unit that gave words last: a filter may have written them anew, and what was heard must stay.
    const { guessed } = turn.known!
    // Speech that needs no look at its words. An answer with a start gets all that was heard in it from the report, so
    // only our own chunks of other answers count there. And one with nothing but words of a line is that line's.
    const settled = new Set<number>()
    /** Speech that stands for a line that is not remembered. */
    const ofLine = new Set<number>()
    for (const [{ unit, start }, id] of starts) {
      if (unit.isRemembered) settled.add(id)
      else if (start.speechId !== id) {
        ofLine.add(id)
        const whole = words.flatMap(({ chunk, speechId }) => (speechId === id ? lettersOf((chunk as SpeechChunk).text) : [])).join('')
        if (turn.givers.some((giver) => giver.unit === unit && giver.letters.includes(whole))) settled.add(id)
      }
    }
    for (const [id, unit] of turn.call.further) if (unit.isRemembered) settled.add(id)
    const waits = (at: number) => rest.find(({ unit }) => unit.isRemembered && turn.givers.some((giver) => giver.unit === unit && giver.at <= at))?.unit
    const went = new Map<Unit<Message> | undefined, string>()
    const ownerOf = (chunk: object, speechId: number, at: number): Unit<Message> | undefined => {
      const known = speaker.get(chunk)
      if (known !== undefined || settled.has(speechId)) return known
      const same = sameText(turn, at)
      if (same !== undefined) return same
      if (!guessed.has(speechId)) return keeperOf(turn, at, starts)
      return ofLine.has(speechId) ? waits(at) : undefined
    }
    for (const [at, { chunk, speechId }] of words.entries()) {
      const unit = ownerOf(chunk, speechId, at)
      went.set(unit, (went.get(unit) ?? '') + (chunk as SpeechChunk).text)
    }
    for (const waiting of rest) {
      queue.splice(queue.indexOf(waiting), 1)
      // Half an emoji at the end waited for its other half, which never came.
      this.#keep(waiting.unit, (went.get(waiting.unit) ?? '').replace(/[\ud800-\udbff]$/, ''))
    }
  }
}

function started<Message>(turn: TurnSpeech<Message>): Started<Message> {
  const { opened } = turn
  const { starts, words } = turn.sent!
  const by = `${opened.length} ${starts.length} ${words.length}`
  if (turn.known?.by === by) return turn.known.started
  const found = new Map<Waiting<Message>, number>()
  // What a speech stood for when its finalize came stays so.
  const guessed = new Set(opened.flatMap(({ finalized }) => (finalized !== null && turn.known?.guessed.has(finalized) ? [finalized] : [])))
  turn.known = { by, started: found, guessed }
  for (const waiting of opened) {
    // One that stood for a start stays with that unit once it took a finalize.
    const id = waiting.start.speechId ?? waiting.finalized
    if (id !== null) found.set(waiting, id)
  }
  const taken = new Set([...found.values(), ...opened.map(({ finalized }) => finalized)])
  const others = starts.map((id, at) => ({ id, at })).filter(({ id }) => !taken.has(id))
  if (others.length === 0) return found
  const chunks = Map.groupBy(words.map(({ speechId }, at) => ({ speechId, at })), ({ speechId }) => speechId)
  const chunksOf = (id: number): number[] => (chunks.get(id) ?? []).map(({ at }) => at)
  // First the speech whose words we know. What is left of that is not for a unit that was blocked.
  const unknown: typeof others = []
  for (const other of others) {
    turn.call.further.delete(other.id)
    const known = answersFirst(turn, chunksOf(other.id), knownSpeakers(turn, chunksOf(other.id)), found)
    const waiting = opened.find((one) => !found.has(one) && known.includes(one.unit))
    if (waiting !== undefined) found.set(waiting, other.id)
    else if (known[0] !== undefined) turn.call.further.set(other.id, known[0])
    else {
      unknown.push(other)
      guessed.add(other.id)
    }
  }
  // In order, as in Python.
  for (const waiting of opened) {
    if (found.has(waiting)) continue
    const at = unknown.findIndex((other) => other.at >= waiting.startsBefore || chunksOf(other.id).some((i) => keeperOf(turn, i, found) === waiting.unit))
    if (at !== -1) found.set(waiting, unknown.splice(at, 1)[0]!.id)
  }
  return found
}

/** What is left of a text that a filter cleaned: its stars, its capitals and its spaces may be gone. */
const lettersOf = (text: unknown): string => String(text).toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '')

/**
 * Who keeps the words of a chunk that nobody knows: the unit that gave words last. But a customer may read ahead, and
 * then that may be a line that the model does not learn of. With it they would be lost, so the last answer before it
 * keeps them, unless that has a speech of its own.
 */
function keeperOf<Message>(turn: TurnSpeech<Message>, at: number, starts: Started<Message>): Unit<Message> | undefined {
  const last = speakerOf(turn, at)
  if (last === undefined || last.isRemembered) return last
  const before = turn.opened.slice(0, turn.opened.findIndex(({ unit }) => unit === last))
  return before.findLast((waiting) => waiting.unit.isRemembered && !starts.has(waiting))?.unit ?? last
}

/** So many chunks tell whose words a speech has. */
const ENOUGH = 50

/**
 * Whose words the speech with these chunks has, as far as it is known: the units that we made a chunk of it for, and
 * else those that gave the most of the same letters, at least half of it. A few words may be the same by chance.
 */
function knownSpeakers<Message>({ sent, speaker, givers }: TurnSpeech<Message>, chunks: readonly number[]): readonly Unit<Message>[] {
  const certain = chunks.flatMap((at) => speaker.get(sent!.words[at]!.chunk) ?? [])
  if (certain.length > 0) return certain
  const texts = chunks.slice(0, ENOUGH).map((at) => lettersOf((sent!.words[at]!.chunk as SpeechChunk).text))
  let most = texts.join('').length / 2
  let best: Unit<Message>[] = []
  for (const { unit, letters } of givers) {
    const same = texts.filter((text) => letters.includes(text)).join('').length
    if (same === 0 || same < most) continue
    if (same > most) best = []
    most = same
    best.push(unit)
  }
  return best
}

/**
 * The answers among them. When there is none, those that are in the speech all the same: a line that the model does not
 * learn of may be longer and share words with the answer, or be in one chunk with it. And else the units as they came.
 */
function answersFirst<Message>(
  turn: TurnSpeech<Message>, chunks: readonly number[], known: readonly Unit<Message>[], starts: Started<Message>,
): readonly Unit<Message>[] {
  const answers = known.filter(({ isRemembered }) => isRemembered)
  if (answers.length > 0 && answers.length === known.length) return known
  const texts = chunks.map((at) => lettersOf((turn.sent!.words[at]!.chunk as SpeechChunk).text)).filter((text) => text !== '')
  const whole = texts.join('')
  const lines = turn.givers.filter(({ unit }) => !unit.isRemembered)
  // Nothing but words of the line: when an answer has them all too, it is for the one that opened first.
  if (lines.some(({ letters }) => letters.includes(whole))) return known
  if (answers.length > 0) return answers
  // When nobody is known, a word that an answer has too may be there by chance.
  const others = known.length === 0 ? [] : texts.filter((text) => !lines.some(({ letters }) => letters.includes(text)))
  const waiting = new Set(turn.opened.filter((one) => one.unit.isRemembered && !starts.has(one)).map(({ unit }) => unit))
  const inside = turn.givers.filter(({ unit, at, letters }) => waiting.has(unit) && at <= chunks.at(-1)! && letters !== '' &&
    (whole.includes(letters) || others.some((text) => letters.includes(text))))
  return inside.length > 0 ? inside.map(({ unit }) => unit) : known
}

/** Whose words the chunk at `at` has, or is taken to have: one that the customer made is of the unit that gave words last. */
function speakerOf<Message>({ sent, speaker, givers }: TurnSpeech<Message>, at: number): Unit<Message> | undefined {
  return speaker.get(sent!.words[at]!.chunk) ?? givers.findLast((giver) => giver.at <= at)?.unit
}

/** The unit that gave the letters of the chunk at `at`: the one that gave words last, if it did, or else the first. */
function sameText<Message>(turn: TurnSpeech<Message>, at: number): Unit<Message> | undefined {
  const text = lettersOf((turn.sent!.words[at]!.chunk as SpeechChunk).text)
  if (text.length < 2) return undefined // one letter is in every answer
  const last = speakerOf(turn, at)
  const same = turn.givers.filter((giver) => giver.at <= at && giver.letters.includes(text))
  return (same.find(({ unit }) => unit === last) ?? same[0])?.unit
}
