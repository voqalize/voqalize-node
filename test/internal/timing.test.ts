/**
 * Any order of what can happen in a call: turns, interruptions, speech taken back, app messages, a
 * socket that is slow, and the end. fast-check picks the scripts and, at every wait, who goes on
 * first. What must hold in every order is in `check`.
 *
 * A failure prints its seed and path. To see it again: `FC_SEED=… FC_PATH=… npx vitest run
 * test/internal/timing.test.ts`. `FC_RUNS` runs more of them.
 */
import * as fc from 'fast-check'
import type { Scheduler } from 'fast-check'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type Finalize, type Session, type Turn, type UserMessage } from '../../src/index.ts'
import {
  CancelFrame, EndFrame, FinalizeFrame, InterruptionFrame, RTVIFrame, UserIdleFrame, UserMessageFrame,
} from '../../src/wire/frames.ts'
import { RTVIType } from '../../src/wire/vocabulary.ts'
import { ofKind, openCall, rest, startFrame } from '../support/adapter.ts'
import { captureLogs } from '../support/session.ts'

// ─── What a turn does ─────────────────────────────────────────────────────────

/** `wait` ignores the signal, `race` does not, and `hang` ends by the signal alone. */
type Wait = 'wait' | 'race' | 'hang'
type Step =
  | { do: 'say'; chunks: (string | Wait)[]; end: boolean; cancel: 'no' | 'await' | 'beside' }
  | { do: Wait | 'throw' | 'nonsense' | 'act' }
interface Script {
  steps: Step[]
  cleanup: 'none' | 'wait' | 'yield' | 'throw'
}

const wait = fc.constantFrom<Wait>('wait', 'race')
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 6, arbitrary: fc.record({
    do: fc.constant('say' as const),
    chunks: fc.array(fc.oneof({ weight: 2, arbitrary: fc.constantFrom('a', 'bc', '🙂') }, wait), { maxLength: 4, size: 'max' }),
    end: fc.oneof({ weight: 5, arbitrary: fc.constant(true) }, fc.constant(false)),
    cancel: fc.oneof({ weight: 3, arbitrary: fc.constant('no' as const) }, fc.constantFrom('await' as const, 'beside' as const)),
  }) },
  { weight: 2, arbitrary: fc.record({ do: wait }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constantFrom('hang' as const, 'throw' as const, 'nonsense' as const, 'act' as const) }) },
)
const script: fc.Arbitrary<Script> = fc.record({
  steps: fc.array(step, { maxLength: 4, size: 'max' }),
  cleanup: fc.constantFrom('none' as const, 'wait' as const, 'yield' as const, 'throw' as const),
})

// ─── What Voqalize does ───────────────────────────────────────────────────────

type Event =
  | { do: 'message' | 'idle'; script: Script }
  | { do: 'interrupt'; back: number }
  | { do: 'app' | 'hold' | 'read' }
  | { do: 'pass'; ms: number }

const event: fc.Arbitrary<Event> = fc.oneof(
  { weight: 5, arbitrary: fc.record({ do: fc.constantFrom('message' as const, 'idle' as const), script }) },
  { weight: 4, arbitrary: fc.record({ do: fc.constant('interrupt' as const), back: fc.constantFrom(0, 0, 0, 1, 2) }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constantFrom('app' as const, 'hold' as const, 'hold' as const, 'read' as const) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('pass' as const), ms: fc.constantFrom(1_000, 10_000) }) },
)
const plan = fc.record({
  bursts: fc.array(fc.record({
    // They arrive together, with no moment for the brain in between.
    events: fc.oneof({ weight: 3, arbitrary: fc.tuple(event) }, fc.array(event, { minLength: 2, maxLength: 3 })),
    // Whether the event loop goes round before the next burst: else a turn has not begun yet.
    apart: fc.oneof({ weight: 5, arbitrary: fc.constant(true) }, fc.constant(false)),
  }), { maxLength: 10, size: 'max' }),
  ending: fc.constantFrom('end' as const, 'cancel' as const, 'socket' as const, 'brain' as const),
  /** Whether Voqalize answers a cancelled speech. If not, the wait runs into its limit. */
  answers: fc.boolean(),
  /** Whether the call ends while turns still run. */
  early: fc.boolean(),
})
type Plan = typeof plan extends fc.Arbitrary<infer T> ? T : never

const never = new Promise<never>(() => {})

interface Seen {
  turn: number
  /** `said`: what it yielded so far; after a cut, what it had yielded by then. */
  speech: { start: SpeechStart; said: string; cancelled: boolean; outcome?: string; end?: true }[]
  entered: boolean
  cleanedUp: number
  /** Whether its signal aborted in the middle. */
  cut: boolean
}

class Player extends Brain {
  readonly scripts = new Map<string, Script>()
  readonly turns: Seen[] = []
  readonly finals: Finalize[] = []
  readonly rules: string[] = []
  cancels = { asked: 0, settled: 0, tooLate: 0 }
  ends = 0
  watermark = () => 0
  readonly #s: Scheduler

  constructor(s: Scheduler) {
    super()
    this.#s = s
  }

  override greet() {
    return 'hello'
  }

  override onUserMessage(session: Session, msg: UserMessage, turn: Turn) {
    return this.#play(this.scripts.get(msg.text)!, Number(msg.text), session, turn)
  }

  override onUserIdle(session: Session, idle: { level: number }, turn: Turn) {
    return this.#play(this.scripts.get(String(idle.level))!, idle.level, session, turn)
  }

  override async onRtvi(session: Session) {
    if (this.ends > 0) this.rules.push('an app message began after onSessionEnd')
    await this.#pause('app')
    session.sendRtvi(RTVIType.SERVER_MESSAGE, 'app')
  }

  override onFinalize(_session: Session, fin: Finalize) {
    this.finals.push(fin)
    return Promise.resolve()
  }

  override async onSessionEnd() {
    this.ends++
    if (this.turns.some((t) => t.entered && t.cleanedUp === 0)) this.rules.push('onSessionEnd came before the cleanup of a turn')
    await rest(1)
    if (this.cancels.settled + this.cancels.tooLate < this.cancels.asked) this.rules.push('a cancel was still waited for in onSessionEnd')
    await this.#pause('session end')
  }

  #pause(what: string): Promise<unknown> {
    return this.#s.schedule(Promise.resolve(), what)
  }

  #wait(kind: Wait, turn: Turn, what: string): Promise<unknown> {
    if (kind === 'hang') return turn.race(never)
    return kind === 'race' ? turn.race(this.#pause(what)) : this.#pause(what)
  }

  async *#play(script: Script, id: number, session: Session, { signal, race }: Turn) {
    const turn = { signal, race }
    const seen: Seen = { turn: id, speech: [], entered: true, cleanedUp: 0, cut: false }
    if (id <= this.watermark()) this.rules.push(`turn ${id} began after it was interrupted`)
    if (this.ends > 0) this.rules.push(`turn ${id} began after onSessionEnd`)
    if (this.turns.some((t) => t.turn >= id)) this.rules.push(`turn ${id} began out of order`)
    this.turns.push(seen)
    signal.addEventListener('abort', () => {
      if (seen.cleanedUp === 0) seen.cut = true
    })
    try {
      for (const [i, step] of script.steps.entries()) {
        const what = `turn ${id} step ${i}`
        if (step.do === 'throw') throw new Error('the script throws')
        else if (step.do === 'nonsense') yield 'nonsense' as never
        else if (step.do === 'act') session.sendRtvi(RTVIType.SERVER_MESSAGE, 'act')
        else if (step.do !== 'say') await this.#wait(step.do, turn, what)
        else {
          const unit: Seen['speech'][number] = { start: new SpeechStart(), said: '', cancelled: false }
          yield unit.start
          seen.speech.push(unit)
          for (const chunk of step.chunks) {
            if (chunk === 'wait' || chunk === 'race' || chunk === 'hang') await this.#wait(chunk, turn, what)
            else {
              if (!seen.cut) unit.said += chunk
              yield new SpeechChunk(chunk)
            }
          }
          if (step.cancel !== 'no') {
            unit.cancelled = true
            this.cancels.asked++
            if (seen.cut) this.cancels.tooLate++ // by a turn that ignores its signal
            const cancel = session.cancelSpeech(unit.start.speechId).then(
              () => void (unit.outcome = 'answered'),
              (error: unknown) => void (unit.outcome = (error as Error).name),
            ).then(() => void this.cancels.settled++)
            if (step.cancel === 'await') await race(cancel)
          }
          if (step.end) {
            unit.end = true
            yield new SpeechEnd()
          }
        }
      }
    } finally {
      if (script.cleanup === 'wait') await this.#pause(`turn ${id} cleanup`)
      seen.cleanedUp++
      if (script.cleanup === 'yield') yield new SpeechChunk('')
      if (script.cleanup === 'throw') throw new Error('the cleanup throws')
    }
  }
}

async function play(s: Scheduler, { bursts, ending, answers, early }: Plan) {
  const brain = new Player(s)
  const finalized = new Set<bigint>()
  const heardOf = (id: bigint): string =>
    ofKind(call.frames, 'SpeechChunkFrame').filter((f) => f.speechId === id).map((f) => f.text).join('')
  const finalize = (id: bigint): void => {
    if (finalized.has(id)) return
    finalized.add(id)
    call.runner.enqueueInbound(new FinalizeFrame({ speechId: id, heardText: heardOf(id) }))
  }
  const call = openCall(brain, {
    onFrame: (frame) => {
      if (frame.frame === 'SpeechCancelFrame' && answers) void s.schedule(Promise.resolve(), 'answer').then(() => finalize(frame.speechId))
    },
  })
  /** Until nobody has anything to do but wait for a clock or a signal. */
  const calm = async (): Promise<void> => {
    do {
      await rest()
      await s.waitIdle()
      await rest()
    } while (s.count() > 0)
  }

  const cuts: { through: number; at: number }[] = []
  let turn = 1
  let watermark = 0
  brain.watermark = () => watermark
  await call.receive(startFrame())

  let over: Promise<void> | null = null
  const finish = async (): Promise<void> => {
    if (ending === 'end') call.runner.enqueueInbound(new EndFrame())
    else if (ending === 'cancel') call.runner.enqueueInbound(new CancelFrame())
    else if (ending === 'socket') over = call.runner.cancel()
    else brain.session.end()
    if (ending === 'brain') call.runner.enqueueInbound(new EndFrame()) // Voqalize answers it so
  }
  const sequence = bursts.map(({ events, apart }, i) => ({
    label: `burst ${i}: ${events.map((e) => e.do).join(', ')}`,
    builder: async (): Promise<void> => {
      for (const e of events) {
        if (e.do === 'message' || e.do === 'idle') {
          turn++
          brain.scripts.set(String(turn), e.script)
          call.runner.enqueueInbound(
            e.do === 'message'
              ? new UserMessageFrame({ turnId: BigInt(turn), text: String(turn) })
              : new UserIdleFrame({ turnId: BigInt(turn), level: turn }),
          )
        } else if (e.do === 'interrupt') {
          watermark = Math.max(watermark, turn - e.back)
          call.runner.enqueueInbound(new InterruptionFrame({ throughTurn: BigInt(turn - e.back) }))
          const cut = { through: turn - e.back, at: Infinity }
          cuts.push(cut)
          // The feeder has it by then. Later than that counts.
          void rest(1).then(() => (cut.at = call.frames.length))
        } else if (e.do === 'app') call.runner.enqueueInbound(new RTVIFrame({ type: RTVIType.CLIENT_MESSAGE }))
        else if (e.do === 'hold') call.reading = false
        else if (e.do === 'read') call.read()
        else if (e.do === 'pass') await call.advance(e.ms)
      }
      if (apart) await rest()
    },
  }))
  if (early) sequence.push({ label: ending, builder: finish })
  await s.waitFor(s.scheduleSequence(sequence).task)
  await calm()
  if (!early) {
    // Everything has played. A turn that waited for that may go on and say more.
    for (let known = -1; known < finalized.size; ) {
      known = finalized.size
      call.read()
      if (!answers) await call.advance(10_000)
      await calm()
      for (const { speechId } of ofKind(call.frames, 'SpeechStartFrame')) finalize(speechId)
      await calm()
    }
    await finish()
    await calm()
  }
  // What still waits, waits for a limit.
  await call.advance(20_000)
  await calm()
  await call.advance(20_000)
  await calm()
  call.read()
  await over
  return { brain, call, cuts, ending, answers, early }
}

function check({ brain, call, cuts, ending, answers, early }: Awaited<ReturnType<typeof play>>): void {
  expect(brain.rules).toEqual([])

  // Each piece of speech: one start with a new id, its chunks, one end at most, and nothing behind it.
  const units = new Map<bigint, { turn: number; text: string; ended: boolean; cancelled: boolean; last: number }>()
  for (const [i, frame] of call.frames.entries()) {
    if (frame.frame === 'SpeechStartFrame') {
      expect(frame.speechId).toBe(BigInt(units.size + 1))
      units.set(frame.speechId, { turn: Number(frame.turnId), text: '', ended: false, cancelled: false, last: -1 })
    } else if (frame.frame === 'SpeechChunkFrame') {
      const unit = units.get(frame.speechId)!
      expect(unit.ended).toBe(false)
      unit.text += frame.text
      unit.last = i
    } else if (frame.frame === 'SpeechEndFrame') {
      const unit = units.get(frame.speechId)!
      expect(unit.ended).toBe(false)
      unit.ended = true
    } else if (frame.frame === 'SpeechCancelFrame') units.get(frame.speechId)!.cancelled = true
  }

  // No text of a turn that is over, not even what was queued before, and whether it still ran or not.
  const interrupted = (turn: number): boolean => cuts.some((cut) => turn <= cut.through)
  for (const { through, at } of cuts) {
    for (const unit of units.values()) if (unit.turn <= through) expect(unit.last).toBeLessThan(at)
  }

  for (const seen of brain.turns) {
    expect(seen.cleanedUp, `the cleanup of turn ${seen.turn}`).toBe(1)
    for (const [i, { start, said, cancelled, outcome, end }] of seen.speech.entries()) {
      const unit = units.get(BigInt(start.speechId!))!
      expect(unit.turn).toBe(seen.turn)
      expect(cancelled || !unit.cancelled).toBe(true)
      expect(said.startsWith(unit.text)).toBe(true)
      if (!seen.cut && !cancelled) expect([interrupted(seen.turn) ? said : unit.text, unit.ended]).toEqual([said, true])
      // Voqalize closes what it took back. Without its answer the speech is still open, so it is ended.
      if (outcome === 'answered') expect(unit.ended).toBe(false)
      // Python forgets that end when the brain began another speech in its place, and so do we.
      const replaced = end !== true && i < seen.speech.length - 1
      if (outcome === 'TimeoutError' && !answers && !seen.cut && !replaced) expect(unit.ended).toBe(true)
    }
  }

  for (const fin of brain.finals) {
    const unit = units.get(BigInt(fin.speechId))!
    expect(fin.generated.startsWith(fin.heard)).toBe(true)
    const seen = brain.turns.find((t) => t.turn === unit.turn)
    const speech = seen?.speech.find((u) => u.start.speechId === fin.speechId)
    // What an interruption threw away counts as generated all the same.
    if (!early && speech !== undefined && !seen!.cut && !speech.cancelled) expect(fin.generated).toBe(speech.said)
    else if (!early && !interrupted(unit.turn)) expect(fin.generated).toBe(unit.text)
  }
  if (!early) expect(brain.finals).toHaveLength(units.size)

  expect(brain.cancels.settled).toBe(brain.cancels.asked)
  expect(brain.ends).toBe(1)
  expect(call.closed).toHaveLength(ending === 'socket' ? 0 : 1)
  expect(call.clock.nextDue(), 'a timer is left').toBeNull()
}

let logs: ReturnType<typeof captureLogs>
let strays: unknown[]
const stray = (error: unknown): void => void strays.push(error)
beforeEach(() => {
  logs = captureLogs()
  strays = []
  process.on('unhandledRejection', stray)
})
afterEach(() => {
  logs.stop()
  process.off('unhandledRejection', stray)
})

const env = (name: string): number | undefined => (process.env[name] === undefined ? undefined : Number(process.env[name]))

test('every order of turns, interruptions, cancels and the end keeps the rules', { timeout: 600_000 }, async () => {
  const seed = env('FC_SEED')
  const path = process.env['FC_PATH']
  await fc.assert(
    fc.asyncProperty(fc.scheduler(), plan, async (s, p) => {
      logs.lines.length = 0
      check(await play(s, p))
      await rest()
      expect(strays).toEqual([])
      const known = /^brain: (turn \d+ (failed|stopped)|the cleanup of turn)|session s: ending|cancel_speech|the session closes while|still runs 2 s|^session: an app message of type 'client-message' was dropped: the call is ending$/
      expect(logs.lines.filter((l) => l.level !== 'DEBUG' && !known.test(l.message)).map((l) => l.message)).toEqual([])
    }),
    { numRuns: env('FC_RUNS') ?? 300, ...(seed !== undefined && { seed }), ...(path !== undefined && { path }) },
  )
})
