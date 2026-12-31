/**
 * Any mix of answers, tools and interruptions. fast-check picks what the model writes, how long each wait
 * lasts, and after how many promises the caller interrupts, so a cut also falls between two promises. The
 * next turn starts at once, while the old one may still be held up by code around it.
 *
 * To see a failure again: `FC_SEED=… FC_PATH=… npx vitest run test/voice/timing.test.ts`. `FC_RUNS` runs more.
 */
import * as fc from 'fast-check'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Finalize, sessionContext, SpeechChunk, SpeechEnd, SpeechStart, type Session, type Speech } from '../../src/index.ts'
import { currentCall } from '../../src/internal/context.ts'
import { historyOf } from '../../src/voice/internals.ts'
import { tool } from '../../src/voice/index.ts'
import { FinalizeFrame, InterruptionFrame, UserMessageFrame } from '../../src/wire/frames.ts'
import { ofKind, rest, started, textOf } from '../support/adapter.ts'
import { captureLogs } from '../support/session.ts'
import {
  askInTurn, call, chunk, Coach, done, quietSession, say, settled, steppedSession, think, type Message, type OnAbort, type Step,
} from '../support/voice-model.ts'

type Move =
  | { do: 'say' | 'think' | 'leak' | 'hold' }
  | { do: 'call'; tool: 'ping' | 'lookup' | 'boom' | 'wait' | 'hang' | 'none' }
  | { do: 'wait'; ticks: number }
const move: fc.Arbitrary<Move> = fc.oneof(
  { weight: 6, arbitrary: fc.record({ do: fc.constantFrom('say' as const, 'say' as const, 'think' as const, 'hold' as const, 'leak' as const) }) },
  { weight: 5, arbitrary: fc.record({ do: fc.constant('call' as const), tool: fc.constantFrom('ping', 'lookup', 'lookup', 'boom', 'wait', 'wait', 'hang', 'none') }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('wait' as const), ticks: fc.nat(12) }) },
)
const answer = fc.record({
  // The moves of one chunk come together.
  chunks: fc.array(fc.array(move, { minLength: 1, maxLength: 3 }), { maxLength: 5 }),
  ends: fc.constantFrom('finished', 'finished', 'finished', 'malformed', 'without a word', 'error'),
})
const turn = fc.record({
  answers: fc.array(answer, { minLength: 1, maxLength: 3 }),
  onAbort: fc.constantFrom<OnAbort>('throws', 'ends', 'ignores'),
  /** After how many promises the caller interrupts; null lets the turn end by itself. */
  cutAfter: fc.oneof({ weight: 4, arbitrary: fc.nat(150) }, { weight: 1, arbitrary: fc.constant(null) }),
  /** Whether a `respond` of the customer holds each piece of speech back, for that many promises. */
  held: fc.oneof({ weight: 2, arbitrary: fc.constant(0) }, fc.nat(30)),
  /** How much of each piece of speech is heard, as a share of its words. */
  heard: fc.constantFrom(0, 0.5, 1),
})
const env = (name: string): string | undefined => process.env[name]
const RUNS = Number(env('FC_RUNS') ?? 1500)

const ticks = async (n: number): Promise<void> => {
  for (let i = 0; i < n; i++) await null
}

class Player extends Coach {
  held = 0
  override get tools() { return [...super.tools, this.wait, this.hang] }
  wait = tool({ name: 'wait', description: '', needsResultNow: true, run: async () => (await ticks(9), 1) })
  // Never settles, whatever its signal says.
  hang = tool({ name: 'hang', description: '', run: () => new Promise(() => {}) })
  override async *respond(session: Session): AsyncGenerator<Speech, void, void> {
    const { held } = this
    if (held === 0) return yield* super.respond(session)
    for await (const speech of super.respond(session)) {
      await ticks(held)
      yield speech
    }
  }
}

/** Every call has its result right after its message, in order, or neither is there. */
function unpaired(messages: readonly Message[]): string[] {
  return messages.flatMap((message, i) => {
    const names = (type: 'call' | 'result', of?: Message) => (of?.parts ?? []).flatMap((p) => (p.type === type ? [p.name] : []))
    const wrong: string[] = []
    if (message.parts.length === 0) wrong.push(`message ${i} is empty`)
    if (message.role === 'results' && messages[i - 1]?.role !== 'model') wrong.push(`results ${i} follow no answer`)
    const next = messages[i + 1]
    const got = next?.role === 'results' ? names('result', next) : []
    if (message.role === 'model' && names('call', message).join() !== got.join()) wrong.push(`calls ${names('call', message)} but results ${got}`)
    return wrong
  })
}

let logs: ReturnType<typeof captureLogs>
const strays: unknown[] = []
const stray = (error: unknown): void => void strays.push(error)
beforeEach(() => {
  logs = captureLogs()
  process.on('unhandledRejection', stray)
})
afterEach(() => {
  logs.stop()
  process.off('unhandledRejection', stray)
})

test('the conversation is in order, a cut turn is silent, and what was heard is what is kept', async () => {
  const seen = { cut: 0, done: 0, failed: 0, spoken: 0, results: 0 }
  await fc.assert(fc.asyncProperty(fc.array(turn, { minLength: 1, maxLength: 4 }), async (turns) => {
    logs.lines.length = 0
    const kept: string[] = []
    const said: string[] = []
    let word = 0
    const steps: { turnId: number }[] = []
    const brain = new Player([])
    const units: { words: string; share: number }[] = []
    const wrong: string[] = []
    const running: { finished: Promise<void>; length: number; turn: ReturnType<typeof askInTurn> }[] = []
    let requests = 0

    for (const [i, { answers, onAbort, cutAfter, held, heard }] of turns.entries()) {
      const script = answers.map(({ chunks, ends }): Step[] => [
        ...chunks.flatMap((moves): Step[] => {
          const waits = moves.flatMap((m) => (m.do === 'wait' ? [() => ticks(m.ticks)] : []))
          const parts = moves.flatMap((m) => {
            if (m.do === 'wait') return []
            if (m.do === 'call') return [call(m.tool === 'none' ? 'nobody' : m.tool)]
            if (m.do === 'think') return [think('hm')]
            return [say(m.do === 'leak' ? 'default_api:x ' : m.do === 'hold' ? 'default' : `w${++word} `)]
          })
          return [...waits, chunk(...parts)]
        }),
        ...(ends === 'error' ? [new Error('stream broke')] : ends === 'without a word' ? [] : [done({ malformed: ends === 'malformed' })]),
      ])
      // Each turn has a model of its own: an old one that goes on takes none of the new answers.
      const player = Object.assign(brain, { client: new Coach(script).client, held })
      player.client.onAbort = onAbort
      const one = askInTurn(player, `u${i}`, steppedSession(steps), i + 2)
      let unit: (typeof units)[number]
      one.onSpeech((speech) => {
        if (speech.type === 'speechStart') units.push((unit = { words: '', share: heard }))
        if (speech.type === 'speechChunk') unit.words += speech.text
      })
      // `hang` ends by an interruption only.
      const limit = cutAfter ?? (answers.some((a) => a.chunks.flat().some((m) => m.do === 'call' && m.tool === 'hang')) ? 400 : null)
      if (limit === null) await one.finished
      else {
        await ticks(limit)
        one.cut()
      }
      wrong.push(...unpaired(historyOf(brain) as Message[]))
      running.push({ finished: one.finished, length: one.out.length, turn: one })
      for (const sent of player.client.requests) wrong.push(...unpaired(sent))
      requests += player.client.requests.length
      // Voqalize reports what was heard, sometimes after the next turn has begun.
      if (heard !== 0.5) await finalize()
    }
    await Promise.all(running.map((r) => r.finished))
    await settled()
    await finalize()

    async function finalize(): Promise<void> {
      for (const unit of units.splice(0)) {
        const pieces = unit.words.match(/\S+ ?/g) ?? []
        const text = pieces.slice(0, Math.ceil(pieces.length * unit.share)).join('')
        kept.push(...(text.match(/w\d+/g) ?? []))
        said.push(...(unit.words.match(/w\d+/g) ?? []))
        void brain.onFinalize(quietSession, new Finalize({ speechId: 1, heard: text, generated: unit.words }))
      }
    }

    const messages = historyOf(brain) as Message[]
    wrong.push(...unpaired(messages))
    expect(wrong).toEqual([])
    for (const { turn: one, length } of running) expect(one.out).toHaveLength(length)
    // A word that went out is kept when it was heard, and only then.
    const words = messages.flatMap((m) => m.parts.flatMap((p) => (p.type === 'text' ? (p.text.match(/w\d+/g) ?? []) : [])))
    expect(words.filter((w) => said.includes(w))).toEqual(kept)
    expect(logs.lines.filter((l) => l.level === 'INFO').length).toBe(turns.length)
    expect(steps.filter((s) => (s as { kind?: string }).kind === 'model')).toHaveLength(requests)
    expect(strays).toEqual([])
    for (const { turn: one } of running) seen[one.how as 'cut']++
    seen.spoken += said.length
    seen.results += messages.filter((m) => m.role === 'results').length
  }), {
    numRuns: RUNS,
    ...(env('FC_SEED') !== undefined && { seed: Number(env('FC_SEED')) }),
    ...(env('FC_PATH') !== undefined && { path: env('FC_PATH')! }),
  })
  // The plans reach what they are meant to.
  if (RUNS >= 1000) for (const [what, count] of Object.entries(seen)) expect([what, count > 100]).toEqual([what, true])
}, 120_000)

/** What happens in one of two calls that share a brain. */
const event = fc.record({
  call: fc.nat(1),
  what: fc.oneof(
    { weight: 4, arbitrary: fc.record({
      do: fc.constant('user' as const),
      /** The words of its answers, with a pause after each; a tool call after the first answer or none. */
      pauses: fc.array(fc.nat(25), { minLength: 1, maxLength: 5 }),
      follow: fc.boolean(),
      leak: fc.boolean(),
      /** Whether it steps the answer inside a `sessionContext`. */
      logged: fc.boolean(),
      /**
       * What the customer's code does with a start of speech. `joins`: one start for a line and all its answers.
       * `line first`: a line goes out between the start and its going on. `late`: a start of its own, once words pass.
       * `ahead`: stays some events ahead of what it speaks. `whole`: checks each answer at its end. Both make all anew.
       */
      start: fc.constantFrom('passes', 'passes', 'holds', 'holds for ever', 'swallows', 'sends its own', 'joins', 'joins', 'line first', 'late', 'ahead', 'whole'),
      /** How many chunks a filter lets through before it drops the rest; with `late`, how many it drops before that; with `whole`, how many answers. */
      passes: fc.oneof(fc.constant(Infinity), { weight: 2, arbitrary: fc.nat(3) }),
      /** Whether it makes each chunk anew. */
      remakes: fc.boolean(),
      /** What it says after the answer. `own`: a start and words of its own, where it swallowed all of ours. */
      instead: fc.constantFrom('nothing', 'line', 'remembered', 'own'),
    }) },
    { weight: 2, arbitrary: fc.record({ do: fc.constant('cut' as const) }) },
    { weight: 4, arbitrary: fc.record({ do: fc.constant('heard' as const), share: fc.constantFrom(0, 0.5, 1) }) },
    { weight: 2, arbitrary: fc.record({ do: fc.constant('redial' as const) }) },
  ),
  wait: fc.nat(60),
})

/** What the customer's own `respond` does with the starts, for the turn that begins next. */
class Meddler extends Coach {
  start = 'passes'
  logged = false
  passes = Infinity
  instead = 'nothing'
  remakes = false
  line: object = {}
  /** The words that never went on, in any turn, with their call and the start of ours that did. */
  readonly dropped = new Map<string, { line: object; start: SpeechStart | null }>()
  /** Each turn keeps its own model: a second request of an old turn takes no answer of a new one. */
  readonly #models = new WeakMap<object, Coach['client']>()
  protected override modelStream(contents: Parameters<Coach['modelStream']>[0], request: Parameters<Coach['modelStream']>[1], signal: AbortSignal) {
    return this.#models.get(currentCall()!.turn!)!.stream(contents, request.choice, signal)
  }
  override onFinalize(...args: Parameters<Coach['onFinalize']>) {
    return sessionContext('mine', () => super.onFinalize(...args))
  }
  override async *respond(session: Session): AsyncGenerator<Speech, void, void> {
    const { start, logged, instead, remakes, line: call } = this
    let ours: SpeechStart | null = null
    /** Where the customer swallows all: the words of the first answer, for which their own start will stand. */
    const first: { line: object; start: SpeechStart | null }[] = []
    let answers = 0
    /** With `late`: what was dropped of this answer. A start that comes after all stands for the answer. */
    let before: { line: object; start: SpeechStart | null }[] = []
    let { passes } = this
    const { turn } = currentCall()!
    this.#models.set(turn!, this.client)
    let held: Speech | null = null
    const answer = super.respond(session)
    if (start === 'joins') {
      const line = this.sayLine('One moment. ')
      for (let i = 0; i < 2; i++) yield (await line.next()).value as Speech
    }
    /** What waits to be spoken, with `ahead`. */
    const queue: Speech[] = []
    let whole = ''
    try {
      while (start === 'ahead' || start === 'whole') {
        const step = queue.length < 4 ? await answer.next() : null
        if (step !== null && step.done !== true) {
          const speech = step.value
          if (start === 'ahead') queue.push(speech)
          else if (speech.type === 'speechChunk') whole += speech.text
          else if (speech.type === 'speechEnd') {
            if (passes-- > 0) for (const w of whole.match(/w\d+/g) ?? []) this.dropped.set(w, { line: call, start: null })
            else yield* [new SpeechStart(), new SpeechChunk(whole), new SpeechEnd()]
            whole = ''
          }
          if (queue.length < 4) continue
        }
        const speech = queue.shift()
        if (speech === undefined) break
        if (speech.type === 'speechStart') yield (ours = new SpeechStart())
        else yield speech.type === 'speechChunk' ? new SpeechChunk(speech.text) : new SpeechEnd()
      }
    } finally {
      // Cut: these words were written, and wait for a start that went out, or for none.
      for (const speech of queue) {
        if (speech.type === 'speechStart') ours = null
        if (speech.type === 'speechChunk') for (const w of speech.text.match(/w\d+/g) ?? []) this.dropped.set(w, { line: call, start: ours })
      }
    }
    while (true) {
      const step = await (logged ? sessionContext('mine', () => answer.next()) : answer.next())
      if (step.done === true) break
      const speech = step.value
      if (speech.type === 'speechStart') answers++
      if (speech.type === 'speechChunk' && (start === 'swallows' || (start === 'late' ? passes-- > 0 : passes-- <= 0))) {
        for (const w of speech.text.match(/w\d+/g) ?? []) {
          const word = { line: call, start: ours }
          this.dropped.set(w, word)
          if (answers === 1) first.push(word)
          before.push(word)
        }
        continue
      }
      if (start === 'late') {
        if (speech.type === 'speechChunk' && ours === null) {
          ours = new SpeechStart()
          for (const word of before) word.start = ours
          yield ours
        }
        if (speech.type === 'speechStart') before = []
        if (speech.type === 'speechChunk') yield remakes ? new SpeechChunk(speech.text) : speech
        if (speech.type === 'speechEnd' && ours !== null) yield speech
        if (speech.type !== 'speechChunk') ours = null
        continue
      }
      if (start === 'line first' && speech.type === 'speechStart') yield* this.sayLine('Wait.')
      if (start === 'swallows' || (start === 'joins' && speech.type !== 'speechChunk')) continue
      if (speech.type === 'speechStart' && start !== 'passes') {
        held = start === 'sends its own' ? new SpeechStart() : speech
        if (start === 'holds for ever') await turn!.race(new Promise(() => {}))
        await ticks(20)
        ours = held as SpeechStart
        yield held
      } else {
        if (speech.type === 'speechStart') ours = speech
        yield remakes && speech.type === 'speechChunk' ? new SpeechChunk(speech.text) : speech
      }
    }
    if (start === 'joins') yield new SpeechEnd()
    if (instead === 'line' || instead === 'remembered') yield* this.sayLine('No.', { remember: instead === 'remembered' })
    if (instead === 'own' && start === 'swallows') {
      const own = new SpeechStart()
      for (const word of first) word.start = own
      yield* [own, new SpeechChunk('No.'), new SpeechEnd()]
    }
  }
}

test('in two calls on one brain each finalize finds its own words, and nothing else stays', async () => {
  const seen = { early: 0, late: 0, unsent: 0, redialed: 0, 'both live': 0, joined: 0, 'joined and unsent': 0, dropped: 0, 'dropped, no finalize': 0 }
  await fc.assert(fc.asyncProperty(fc.array(event, { minLength: 3, maxLength: 14 }), async (events) => {
    logs.lines.length = 0
    const brain = new Meddler([])
    let word = 0
    const written: string[] = []
    const kept: string[] = []
    /** The words of each answer that shares the start of a line. No finalize is for them. */
    const joined: { words: string[]; at: Line }[] = []
    /** Words of a call that ended before its report: they stay as they were spoken. */
    const unreported = new Set<string>()
    const dial = async () => ({ line: await started(brain), turn: 1n, reported: 0 })
    const lines = [await dial(), await dial()]
    /** The words of each turn, in the order in which its model wrote them. */
    const turns: string[][] = []
    type Line = (typeof lines)[number]
    const wordsOf = (text: string): string[] => text.match(/w\d+/g) ?? []
    const unitsOf = ({ line }: Line) => ofKind(line.frames, 'SpeechStartFrame').map(({ speechId }) => ({
      speechId,
      ended: line.frames.some((f) => f.frame === 'SpeechEndFrame' && f.speechId === speechId),
      words: ofKind(line.frames, 'SpeechChunkFrame').filter((f) => f.speechId === speechId).map((f) => f.text).join(''),
    }))
    const report = async (at: Line, share: number): Promise<void> => {
      const unit = unitsOf(at)[at.reported]
      if (unit === undefined) return
      at.reported++
      seen[unit.ended ? 'late' : 'early']++
      const pieces = unit.words.match(/\S+ ?/g) ?? []
      const heardText = pieces.slice(0, Math.ceil(pieces.length * share)).join('')
      if (!unit.words.startsWith('One moment. ')) kept.push(...wordsOf(heardText))
      await at.line.adapter.handleFrame(new FinalizeFrame({ speechId: unit.speechId, heardText }))
    }

    for (const { call: which, what, wait } of events) {
      const at = lines[which]!
      if (what.do === 'user') {
        turns.push([])
        const say1 = (): Step[] => {
          const words: string[] = []
          if (what.start === 'joins') joined.push({ words, at })
          return what.pauses.flatMap((n): Step[] => {
            words.push(`w${++word}`)
            written.push(`w${word}`)
            turns.at(-1)!.push(`w${word}`)
            // Some pauses outlast the start of the turn below, so that things come while the answer runs.
            return [() => (n > 15 ? rest(n - 15) : ticks(n)), chunk(say(`w${word} `))]
          })
        }
        const first = [...say1(), ...(what.follow ? [chunk(call('lookup'))] : []), ...(what.leak ? [chunk(say('default_api:x'))] : []), done()]
        // Every request of the turn has an answer; a leaked call asks once more.
        Object.assign(brain, { client: new Coach([first, [...say1(), done()], [...say1(), done()]]).client, start: what.start, logged: what.logged, passes: what.passes, instead: what.instead, remakes: what.remakes, line: at })
        await at.line.adapter.handleFrame(new UserMessageFrame({ turnId: ++at.turn, text: 'q', language: '' }))
        // The turn reads its script when it begins.
        await rest(1)
      }
      if (what.do === 'cut') await at.line.adapter.handleFrame(new InterruptionFrame({ throughTurn: at.turn }))
      if (what.do === 'heard') await report(at, what.share)
      if (what.do === 'redial') {
        await at.line.adapter.close()
        for (const unit of unitsOf(at).slice(at.reported)) wordsOf(unit.words).forEach((w) => unreported.add(w))
        lines[which] = await dial()
        seen.redialed++
      }
      await ticks(wait)
    }
    for (const at of lines) {
      await at.line.adapter.handleFrame(new InterruptionFrame({ throughTurn: at.turn }))
      await rest()
      while (at.reported < unitsOf(at).length) await report(at, 1)
    }
    if (lines.every((at) => at.reported > 0)) seen['both live']++

    const messages = historyOf(brain) as Message[]
    expect(unpaired(messages)).toEqual([])
    const words = messages.flatMap((m) => m.parts.flatMap((p) => (p.type === 'text' ? wordsOf(p.text) : [])))
    const others = new Set([...unreported, ...brain.dropped.keys(), ...joined.flatMap((answer) => answer.words)])
    expect(words.filter((w) => written.includes(w) && !others.has(w)).sort()).toEqual(kept.sort())
    // Each is on its own message: the words of a turn are in the order in which its model wrote them, each once, and no
    // message has words of two turns.
    for (const own of turns) expect(words.filter((w) => own.includes(w))).toEqual(own.filter((w) => words.includes(w)))
    for (const m of messages) {
      const said = m.parts.flatMap((p) => (p.type === 'text' ? wordsOf(p.text) : []))
      expect(turns.filter((own) => said.some((w) => own.includes(w))).length).toBeLessThan(2)
    }
    // Of an answer under the start of a line all that was sent stays, and nothing else.
    for (const { words: answer, at } of joined) {
      const went = wordsOf(textOf(at.line.frames)).filter((w) => answer.includes(w))
      expect(words.filter((w) => answer.includes(w))).toEqual(went)
      seen[went.length === 0 ? 'joined and unsent' : 'joined']++
    }
    // What a filter held back is in no later request.
    Object.assign(brain, { client: new Coach([[done()]]).client, start: 'passes', instead: 'nothing' })
    await lines[0]!.line.adapter.handleFrame(new UserMessageFrame({ turnId: ++lines[0]!.turn, text: 'q', language: '' }))
    await rest()
    expect(brain.client.requests).toHaveLength(1)
    const asked = wordsOf(JSON.stringify(brain.client.requests))
    for (const [w, { line, start }] of brain.dropped) {
      // Where a start went out, ours or one that stands for it, it is as in Python: the text is whole until the finalize.
      const waits = start !== null && start.speechId !== null &&
        unitsOf(line as Line).slice((line as Line).reported).some(({ speechId }) => Number(speechId) === start.speechId)
      expect([w, asked.includes(w)]).toEqual([w, waits])
      if (waits) seen['dropped, no finalize']++
    }
    // And what went out is there until a finalize says otherwise.
    expect([...unreported].filter((w) => !asked.includes(w))).toEqual([])
    seen.dropped += brain.dropped.size
    seen.unsent += written.filter((w) => !words.includes(w)).length
    expect(strays).toEqual([])
  }), {
    numRuns: RUNS,
    ...(env('FC_SEED') !== undefined && { seed: Number(env('FC_SEED')) }),
    ...(env('FC_PATH') !== undefined && { path: env('FC_PATH')! }),
  })
  if (RUNS >= 1000) for (const [what, count] of Object.entries(seen)) expect([what, count > 100]).toEqual([what, true])
}, 120_000)
