/**
 * Which words the model is told that the caller heard, where Node repairs Python (approved differences A1 to A4).
 * All through the adapter, as in a call: it writes the ids of speech, and says which call a finalize is of.
 */
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { sessionContext, type Session, SpeechChunk, SpeechEnd, SpeechStart, type Speech, type Turn, type UserMessage } from '../../src/index.ts'
import { currentCall, newCall, runInCall, type SentSpeech } from '../../src/internal/context.ts'
import { Awaiting } from '../../src/voice/awaiting.ts'
import { Unit } from '../../src/voice/unit.ts'
import { GeminiBrain } from '../../src/gemini/index.ts'
import { OpenAIBrain } from '../../src/openai/index.ts'
import { historyOf } from '../../src/voice/internals.ts'
import { tool } from '../../src/voice/index.ts'
import { FinalizeFrame, InterruptionFrame, UserMessageFrame } from '../../src/wire/frames.ts'
import { ofKind, rest, started, textOf } from '../support/adapter.ts'
import { captureLogs } from '../support/session.ts'
import { ask, call, calls, chunk, Coach, done, gate, history, say, shown, text, think, type Step } from '../support/voice-model.ts'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => { logs = captureLogs() })
afterEach(() => logs.stop())
const never = new Promise<never>(() => {})

/** One call with this brain, and what Voqalize does in it. */
async function dial(brain: Coach, options: Parameters<typeof started>[1] = {}) {
  const open = await started(brain, options)
  let turn = 1n
  return {
    ...open,
    async user(words: string): Promise<void> {
      await open.adapter.handleFrame(new UserMessageFrame({ turnId: ++turn, text: words, language: '' }))
      await rest()
    },
    async cut(): Promise<void> {
      await open.adapter.handleFrame(new InterruptionFrame({ throughTurn: turn }))
      await rest()
    },
    /** The finalize of the n-th speech that went out. */
    async heard(n: number, words: string): Promise<void> {
      const { speechId } = ofKind(open.frames, 'SpeechStartFrame')[n - 1]!
      await open.adapter.handleFrame(new FinalizeFrame({ speechId, heardText: words }))
    },
  }
}

/** Holds each start back until the words after it, and until `gate` is open. */
class Holding extends Coach {
  override async *respond(session: Session): AsyncGenerator<Speech, void, void> {
    const { turn } = currentCall()!
    let start: Speech | null = null
    for await (const speech of super.respond(session)) {
      if (speech.type === 'speechStart') {
        start = speech
        continue
      }
      if (start !== null) {
        await turn!.race(Promise.resolve(this.gate))
        yield start
        start = null
      }
      yield speech
    }
  }
}

describe('A1: speech whose start was never sent', () => {
  test('waits for no finalize and leaves the conversation in the instant of the cut', async () => {
    const brain = new Holding([text('Never heard.'), text('Second answer.'), text('Third answer.')])
    brain.gate = never
    const line = await dial(brain)
    await line.user('q1')
    expect(history(brain)).toEqual(['user: q1', 'model: Never heard.'])
    void line.adapter.handleFrame(new InterruptionFrame({ throughTurn: 2n }))
    expect(history(brain)).toEqual(['user: q1'])
    brain.gate = Promise.resolve()
    await line.user('q2')
    await line.heard(1, 'Second')
    await line.user('q3')
    await line.heard(2, 'Third')
    expect(history(brain)).toEqual(['user: q1', 'user: q2', 'model: Second', 'user: q3', 'model: Third'])
  })

  test('counts from the moment it is passed on, also after the answer has ended', async () => {
    for (const cut of [false, true]) {
      const brain = new Holding([text('First answer.'), text('Second.')])
      const { promise, resolve } = gate()
      brain.gate = promise
      const line = await dial(brain)
      await line.user('q1')
      resolve()
      await rest()
      if (cut) await line.cut()
      await line.heard(1, 'First')
      expect(history(brain)).toEqual(['user: q1', 'model: First'])
    }
  })

  test('is not taken for the greeting while it is held back', async () => {
    class Greeting extends Holding { override greet(): string { return 'Welcome in.' } }
    const brain = new Greeting([text('Answer.')])
    const { promise, resolve } = gate()
    brain.gate = promise
    const line = await dial(brain)
    await line.user('q1')
    await line.heard(1, 'Welcome')
    resolve()
    await rest()
    await line.heard(2, 'Ans')
    expect(history(brain)).toEqual(['user: q1', 'model: Ans', 'model: Welcome'])
  })

  test('is not held for the rest of the call', async () => {
    setFlagsFromString('--expose-gc')
    const collect = runInNewContext('gc') as () => void
    const awaiting = new Awaiting<object>(() => {})
    const call = newCall('s', null)
    /** A turn that opens speech and ends. All that is left of it is what the queue holds. */
    const turnWith = (sends: boolean): WeakRef<object> => {
      const controller = new AbortController()
      const sent: SentSpeech = { starts: [], words: [] }
      const unit = new Unit<object>({})
      runInCall({ ...call, turnId: 2, turn: { signal: controller.signal, race: (work) => Promise.resolve(work) }, sent }, () => {
        const { value } = awaiting.open(awaiting.turn(), unit).next()
        if (sends) sent.starts.push(((value as { speechId: number | null }).speechId = 1))
        controller.abort()
      })
      return new WeakRef(unit)
    }
    const [unsent, sent] = [turnWith(false), turnWith(true)]
    for (let i = 0; i < 3; i++) {
      await rest()
      collect()
    }
    expect([unsent.deref() === undefined, sent.deref() === undefined]).toEqual([true, false])
    expect(runInCall(call, () => awaiting.next(1))).toBe(sent.deref())
  })

  test('keeps the calls that ran, and their results', async () => {
    const brain = new Holding([[chunk(think('hm'), call('ping'), say('One ')), done()]])
    brain.gate = never
    const line = await dial(brain)
    await line.user('q1')
    await line.cut()
    expect(history(brain)).toEqual(['user: q1', 'model: call:ping', 'results: result:ping'])
  })

  test('is out as well when the code around it swallows the start, in a turn that nobody cut', async () => {
    class Silent extends Coach {
      override async *respond(session: Session): AsyncGenerator<Speech, void, void> {
        const mute = this.client.requests.length === 0
        for await (const speech of super.respond(session)) if (!mute) yield speech
      }
    }
    const brain = new Silent([text('Swallowed.'), text('Second.')])
    const line = await dial(brain)
    await line.user('q1')
    await line.user('q2')
    await line.heard(1, 'Sec')
    expect(history(brain)).toEqual(['user: q1', 'user: q2', 'model: Sec'])
  })

  test('a generator that is never read past its start holds nothing up', async () => {
    class Waiting extends Coach {
      override async *respond(session: Session): AsyncGenerator<Speech, void, void> {
        const { turn } = currentCall()!
        for await (const speech of super.respond(session)) {
          if (speech.type === 'speechStart') await turn!.race(Promise.resolve(this.gate))
          yield speech
        }
      }
    }
    const brain = new Waiting([text('Never.'), text('Second.')])
    brain.gate = never
    const line = await dial(brain)
    await line.user('q1')
    await line.cut()
    expect(history(brain)).toEqual(['user: q1'])
    brain.gate = Promise.resolve()
    await line.user('q2')
    await line.heard(1, 'Sec')
    expect(history(brain)).toEqual(['user: q1', 'user: q2', 'model: Sec'])
  })

  test('a start of the customer in place of ours counts as ours', async () => {
    class Loud extends Coach {
      override async *respond(session: Session): AsyncGenerator<Speech, void, void> {
        for await (const speech of super.respond(session)) {
          if (speech.type === 'speechStart') yield new SpeechStart()
          else if (speech.type === 'speechChunk') yield new SpeechChunk(speech.text.toUpperCase())
          else yield new SpeechEnd()
        }
      }
    }
    const brain = new Loud([[chunk(say('One. ')), ...calls('lookup')], text('Two.')])
    const line = await dial(brain)
    await line.user('q1')
    expect(textOf(line.frames)).toBe('ONE. TWO.')
    await line.heard(1, 'ONE')
    await line.cut()
    await line.heard(2, 'TW')
    expect(history(brain)).toEqual(['user: q1', 'model: ONE|call:lookup', 'results: result:lookup', 'model: TW'])
  })

  test.each([true, false])('sayLine, remember: %s', async (remember) => {
    class Lines extends Coach {
      override async *onUserMessage(session: Session, msg: UserMessage, turn: Turn): AsyncGenerator<Speech, void, void> {
        if (msg.text !== 'held') return yield* super.onUserMessage(session, msg, turn)
        const line = this.sayLine('One moment.', { remember })
        const start = (await line.next()).value as Speech
        const words = (await line.next()).value as Speech
        await turn.race(Promise.resolve(this.gate))
        yield* [start, words]
      }
    }
    const brain = new Lines([text('Answer.')])
    brain.gate = never
    const line = await dial(brain)
    await line.user('held')
    expect(history(brain)).toEqual(remember ? ['model: One moment.'] : [])
    await line.cut()
    expect(history(brain)).toEqual([])
    await line.user('q2')
    await line.heard(1, 'Ans')
    expect(history(brain)).toEqual(['user: q2', 'model: Ans'])
  })
})

describe('A1: words that went out under another start', () => {
  type Say = (brain: Join, session: Session) => AsyncGenerator<Speech, void, void>
  /** Does `how` with the answer. The rest of `respond` is as ever. */
  class Join extends Coach {
    how: Say
    constructor(how: Say, answers: Step[][]) {
      super(answers)
      this.how = how
    }
    answer(session: Session) { return super.respond(session) }
    override respond(session: Session) { return this.how(this, session) }
  }
  /** One start of the customer's choice for a line and the answer, with the answer's words as `words` makes them. */
  const joined = (words: (chunk: SpeechChunk) => SpeechChunk | null = (chunk) => chunk, remember = false): Say =>
    async function* (brain, session) {
      let first = true
      for (const part of [brain.sayLine('One moment. ', { remember }), brain.answer(session)]) {
        const ofAnswer = !first
        for await (const speech of part) {
          if (speech.type === 'speechStart' && first) yield speech
          if (speech.type === 'speechStart') first = false
          const chunk = speech.type === 'speechChunk' ? (ofAnswer ? words(speech) : speech) : null
          if (chunk !== null) yield chunk
        }
      }
      yield new SpeechEnd()
    }
  const inCapitals = ({ text: words }: SpeechChunk) => new SpeechChunk(words.toUpperCase())

  test.each<[string, Say, string, string[]]>([
    ['one start for a line and the answer', joined(), 'One moment. First', ['model: First |answer.']],
    ['the line is remembered, and gets the finalize', joined(undefined, true), 'One mo', ['model: One mo', 'model: First |answer.']],
    // What went out in place of the answer's words is what the caller heard.
    ['chunks of its own', joined(inCapitals), 'One moment. FIRST ANSWER.', ['model: FIRST ANSWER.']],
    ['chunks of its own for a part', joined((chunk) => (chunk.text === 'First ' ? chunk : inCapitals(chunk))), 'One moment. First ANSWER.', ['model: First ANSWER.']],
    ['chunks of its own that say something else', joined((chunk) => (chunk.text === 'First ' ? null : new SpeechChunk('No.'))), 'One moment. No.', ['model: No.']],
    ['only its first words', joined((chunk) => (chunk.text === 'First ' ? chunk : null)), 'One moment. First ', ['model: First ']],
    ['words that it drops', joined(() => null), 'One moment. ', []],
    // The next two spoke the answer under one start, which is no other's: the finalize is for the answer.
    ['a start of its own, before the answer began', async function* (brain, session) {
      yield new SpeechStart()
      yield new SpeechChunk('Well, ')
      for await (const speech of brain.answer(session)) if (speech.type === 'speechChunk') yield speech
      yield new SpeechEnd()
    }, 'Well, First', ['model: Well, First']],
    ['a start of its own, before the answer began, and chunks of its own', async function* (brain, session) {
      yield new SpeechStart()
      yield new SpeechChunk('Well, ')
      for await (const speech of brain.answer(session)) if (speech.type === 'speechChunk') yield inCapitals(speech)
      yield new SpeechEnd()
    }, 'Well, FIRST', ['model: Well, FIRST']],
    ['the answer as a line', async function* (brain, session) {
      let all = ''
      for await (const speech of brain.answer(session)) if (speech.type === 'speechChunk') all += speech.text
      for await (const speech of brain.sayLine(all.toUpperCase(), { remember: true })) yield speech
    }, 'FIRST', ['model: FIRST']],
  ])('%s', async (_, how, heard, left) => {
    const brain = new Join(how, [text('First ', 'answer.'), text('Second.')])
    const line = await dial(brain)
    await line.user('q1')
    await line.heard(1, heard)
    expect(history(brain)).toEqual(['user: q1', ...left])
    // And nothing of it takes the next finalize.
    brain.how = (self, session) => self.answer(session)
    await line.user('q2')
    await line.heard(2, 'Sec')
    expect(history(brain)).toEqual(['user: q1', ...left, 'user: q2', 'model: Sec'])
  })

  test('the answer spoken as a line that the model does not learn of: it does not learn of it', async () => {
    const brain = new Join(async function* (self, session) {
      let all = ''
      for await (const speech of self.answer(session)) if (speech.type === 'speechChunk') all += speech.text
      for await (const speech of self.sayLine(all)) yield speech
    }, [text('First answer.')])
    const line = await dial(brain)
    await line.user('q1')
    await line.heard(1, 'First')
    expect(history(brain)).toEqual(['user: q1'])
  })

  test('cut after some of its words: it stays as it was written; cut before any: it goes', async () => {
    for (const [answer, left] of [
      [[chunk(say('First ')), () => never], ['model: First ']],
      [[() => never], []],
      // Held as the beginning of a call, so never given out.
      [[chunk(say('default')), () => never], []],
    ] as [Step[], string[]][]) {
      const brain = new Join(joined(), [answer])
      const line = await dial(brain)
      await line.user('q1')
      await line.cut()
      expect(history(brain)).toEqual(['user: q1', ...left])
    }
  })

  test('cut between the line and the answer that is held back: the answer goes', async () => {
    const brain = new Join(async function* (self, session) {
      const line = self.sayLine('One moment. ')
      yield (await line.next()).value as Speech
      yield (await line.next()).value as Speech
      for await (const speech of self.answer(session)) {
        if (speech.type === 'speechChunk') await currentCall()!.turn!.race(never)
        if (speech.type !== 'speechStart') yield speech
      }
    }, [text('First answer.')])
    const line = await dial(brain)
    await line.user('q1')
    expect(textOf(line.frames)).toBe('One moment. ')
    expect(history(brain)).toEqual(['user: q1', 'model: First answer.'])
    await line.cut()
    expect(history(brain)).toEqual(['user: q1'])
  })

  test('a start of its own stays with the answer that took a finalize for it, whatever is said in it later', async () => {
    const { promise, resolve } = gate()
    class Greeting extends Join { override greet(): string { return 'Welcome.' } }
    const brain = new Greeting(async function* (self, session) {
      yield new SpeechStart()
      const line = self.sayLine('A line. ', { remember: true })
      await line.next()
      const held = (await line.next()).value as Speech
      for await (const speech of self.answer(session)) if (speech.type === 'speechChunk') yield speech
      await promise
      yield held
      yield new SpeechEnd()
      for await (const speech of self.sayLine('The last.', { remember: true })) yield speech
    }, [text('First answer.')])
    const line = await dial(brain)
    await line.user('q1')
    // The finalize of the greeting comes late, and as in Python the answer takes it.
    await line.heard(1, 'Welcome.')
    resolve()
    await rest()
    expect(textOf(line.frames)).toBe('Welcome.First answer.A line. The last.')
    await line.heard(2, 'The')
    expect(history(brain)).toEqual(['user: q1', 'model: A line. ', 'model: Welcome.', 'model: The'])
  })

  test('nor does it pass to another when the start of that answer goes out after all', async () => {
    const { promise, resolve } = gate()
    const brain = new Join(async function* (self, session) {
      const parts = [self.answer(session), self.sayLine('Dropped.', { remember: true })]
      const held: Speech[] = []
      for (const part of parts) for await (const speech of part) held.push(speech)
      yield new SpeechStart()
      yield new SpeechChunk('Mine.')
      yield new SpeechEnd()
      await promise
      yield* held.slice(0, 3)
    }, [text('First answer.'), text('Second.')])
    const line = await dial(brain)
    await line.user('q1')
    await line.heard(1, 'Mine.')
    resolve()
    await rest()
    expect(textOf(line.frames)).toBe('Mine.First answer.')
    expect(history(brain)).toEqual(['user: q1', 'model: Mine.'])
    brain.how = (self, session) => self.answer(session)
    await line.user('q2')
    await line.heard(3, 'Sec')
    expect(history(brain)).toEqual(['user: q1', 'model: Mine.', 'user: q2', 'model: Sec'])
  })

  test('cut after a call written as text: only what passed stays', async () => {
    const passes = joined((chunk) => (chunk.text === 'Well. ' ? chunk : null))
    const brain = new Join(passes, [[chunk(say('Well. ')), chunk(say('SECRET ')), chunk(say('default_api:ping')), () => never]])
    const call = await dial(brain)
    await call.user('q1')
    await call.cut()
    expect(history(brain)).toEqual(['user: q1', 'model: Well. '])
  })

  test('chunks of the customer are for the answer that gave words last', async () => {
    const remade = joined((chunk) => new SpeechChunk(chunk.text.toUpperCase()))
    const brain = new Join(remade, [[chunk(say('First. ')), ...calls('lookup')], text('Second.')])
    const line = await dial(brain)
    await line.user('q1')
    expect(textOf(line.frames)).toBe('One moment. FIRST. SECOND.')
    expect(history(brain)).toEqual(['user: q1', 'model: FIRST. |call:lookup', 'results: result:lookup', 'model: SECOND.'])
  })

  test('one start of the customer for two answers that they block: it stands for the first, and the second goes', async () => {
    const brain = new Join(async function* (self, session) {
      for await (const _ of self.answer(session)) { /* blocked */ }
      yield* [new SpeechStart(), new SpeechChunk('No.'), new SpeechEnd()]
    }, [[chunk(say('SECRET. ')), ...calls('lookup')], text('SECRET too.')])
    const line = await dial(brain)
    await line.user('q1')
    const left = ['user: q1', 'model: SECRET. |call:lookup', 'results: result:lookup']
    expect(history(brain)).toEqual(left)
    await line.heard(1, 'No.')
    left[1] = 'model: No.|call:lookup'
    expect(history(brain)).toEqual(left)
  })

  test('an emoji that the model wrote in two halves stays whole', async () => {
    const brain = new Join(joined(), [text('\ud83d', '\ude00 yes.')])
    const line = await dial(brain)
    await line.user('q1')
    expect(textOf(line.frames)).toBe('One moment. \u{1f600} yes.')
    expect(history(brain).join('').replace('|', '')).toBe('user: q1model: \u{1f600} yes.')
  })

  test('words that a full queue dropped did not go out', async () => {
    const brain = new Join(joined(), [text('First answer.')])
    const line = await dial(brain, { accept: (frame) => frame.frame !== 'SpeechChunkFrame' || !frame.text.includes('First') })
    await line.user('q1')
    expect(history(brain)).toEqual(['user: q1'])
  })

  test('a call written as text after them is cut out, and a real one stays', async () => {
    const leaked = new Join(joined(), [[chunk(say('First. '), say('default_api:ping'), call('ping')), done()]])
    const line = await dial(leaked)
    await line.user('q1')
    await line.heard(1, 'One')
    expect(history(leaked)).toEqual(['user: q1', 'model: First. |call:ping', 'results: result:ping'])
    const dropped = new Join(joined(() => null), [[chunk(say('First. '), call('ping')), done()]])
    await (await dial(dropped)).user('q1')
    expect(history(dropped)).toEqual(['user: q1', 'model: call:ping', 'results: result:ping'])
  })

  test('speech of the customer ahead of an answer that is held back does not count for it', async () => {
    const brain = new Join(async function* (self, session) {
      yield new SpeechStart()
      yield new SpeechChunk('Mine.')
      yield new SpeechEnd()
      for await (const speech of self.answer(session)) {
        await currentCall()!.turn!.race(never)
        yield speech
      }
    }, [text('Never heard.')])
    const line = await dial(brain)
    await line.user('q1')
    await line.cut()
    expect(history(brain)).toEqual(['user: q1'])
  })
})

describe('an answer that a filter blocks', () => {
  type After = (brain: Filter) => AsyncIterable<Speech>
  /** Reads the answer, lets its first `passes` chunks go out, and says something else after it. */
  class Filter extends Coach {
    passes = 0
    before: After = async function* () {}
    after: After = async function* () {}
    override async *respond(session: Session): AsyncGenerator<Speech, void, void> {
      yield* this.before(this)
      let left = this.passes
      for await (const speech of super.respond(session)) {
        if (left === 0) continue
        if (speech.type === 'speechChunk') left--
        yield speech
        if (left === 0) yield new SpeechEnd()
      }
      yield* this.after(this)
      await currentCall()!.turn!.race(Promise.resolve(this.gate))
    }
  }
  const NO = 'I cannot say that.'
  const line = (words = NO, remember = false): After => (brain) => brain.sayLine(words, { remember })
  const own: After = async function* () { yield* [new SpeechStart(), new SpeechChunk(NO), new SpeechEnd()] }

  // Each: what is said before the answer, how much of it passes, what is said after, and what is left of it all.
  test.each<[string, After | null, number, After | null, string[]]>([
    ['then a line', null, 0, line(), []],
    ['then a line that is remembered', null, 0, line(NO, true), [`model: ${NO}`]],
    ['then speech of the customer, which stands for the answer', null, 0, own, [`model: ${NO}`]],
    ['and nothing is said', null, 0, null, []],
    ['after its first words, and nothing is said', null, 1, null, ['model: Well. ']],
    ['after its first words, then a line', null, 1, line(), ['model: Well. ']],
    ['after its first words, then a line that is remembered', null, 1, line(NO, true), ['model: Well. ', `model: ${NO}`]],
    ['after its first words, then speech of the customer', null, 1, own, ['model: Well. ', `model: ${NO}`]],
    ['between two lines', line('One moment.'), 0, line(), []],
    ['between two lines that are remembered', line('One moment.', true), 0, line(NO, true), ['model: One moment.', `model: ${NO}`]],
  ])('%s', async (_, before, passes, after, left) => {
    for (const end of ['by itself', 'cut', 'call lost', 'cut, call lost']) {
      const brain = new Filter([text('Well. ', 'SECRET ', 'words.'), text('Second.')])
      Object.assign(brain, { passes, ...(before && { before }), ...(after && { after }) })
      if (end.startsWith('cut')) brain.gate = never
      let call = await dial(brain)
      await call.user('q1')
      if (end.startsWith('cut')) await call.cut()
      const spoken = ofKind(call.frames, 'SpeechStartFrame').map(({ speechId }) =>
        textOf(call.frames.filter((f) => 'speechId' in f && f.speechId === speechId)))
      if (end.endsWith('lost')) {
        await call.adapter.close()
        call = await dial(brain)
        spoken.length = 0
      }
      for (const [i, words] of spoken.entries()) await call.heard(i + 1, words)
      // `own` after words that passed has no unit of ours, so only a finalize tells of it.
      // And the start of the answer went out: as in Python its text is whole until a finalize comes.
      const kept = !end.endsWith('lost') || (passes === 0 && after !== own) ? left
        : [`model: Well. |SECRET |words.`, ...left.slice(1, after === own ? 1 : undefined)]
      expect([end, ...history(brain)]).toEqual([end, 'user: q1', ...kept])

      Object.assign(brain, { passes: Infinity, before: async function* () {}, after: async function* () {}, gate: Promise.resolve() })
      await call.user('q2')
      expect([end, ...shown(brain.client.requests.at(-1)!)]).toEqual([end, 'user: q1', ...kept, 'user: q2'])
      await call.heard(spoken.length + 1, 'Sec')
      expect(history(brain).at(-1)).toBe('model: Sec')
    }
  })

  test('a start in place of ours, cut before its words, takes its finalize and not the next one', async () => {
    class Own extends Coach {
      override async *respond(session: Session): AsyncGenerator<Speech, void, void> {
        for await (const speech of super.respond(session)) {
          yield speech.type === 'speechStart' ? new SpeechStart() : speech
          if (speech.type === 'speechStart') await currentCall()!.turn!.race(this.gate as Promise<unknown>)
        }
      }
    }
    const brain = new Own([text('First.'), text('Second.')])
    brain.gate = never
    const call = await dial(brain)
    await call.user('q1')
    await call.cut()
    brain.gate = Promise.resolve()
    await call.user('q2')
    await call.heard(1, '')
    expect(history(brain)).toEqual(['user: q1', 'user: q2', 'model: Second.'])
    await call.heard(2, 'Sec')
    expect(history(brain)).toEqual(['user: q1', 'user: q2', 'model: Sec'])
  })

  test('speech that was over before the answer gave a word is not for it', async () => {
    const { promise, resolve } = gate()
    const brain = new Filter([[() => promise, ...text('SECRET words.')], text('Second.')])
    brain.before = own
    brain.gate = never
    const call = await dial(brain)
    await call.user('q1')
    await call.heard(1, NO)
    resolve()
    await rest()
    await call.cut()
    Object.assign(brain, { passes: Infinity, before: async function* () {}, gate: Promise.resolve() })
    await call.user('q2')
    await call.heard(2, 'Sec')
    expect(history(brain)).toEqual(['user: q1', `model: ${NO}`, 'user: q2', 'model: Sec'])
  })

  test('words of the customer in one speech do not give it another that was over before', async () => {
    const brain = new Filter([text('SECRET words.'), text('Second.')])
    brain.before = own
    const { promise, resolve } = gate()
    brain.after = async function* (self) {
      await promise
      for await (const speech of self.sayLine('A line.')) yield speech.type === 'speechChunk' ? new SpeechChunk('A LINE.') : speech
    }
    const call = await dial(brain)
    await call.user('q1')
    // Nothing of ours waits for this speech, which was there before the answer. It counts as a greeting does.
    await call.heard(1, NO)
    resolve()
    await rest()
    await call.heard(2, 'A LINE.')
    expect(history(brain)).toEqual(['user: q1', `model: ${NO}`])
  })
})

describe('speech that the customer puts in another order, or opens late', () => {
  type How = (brain: Own, session: Session) => AsyncGenerator<Speech, void, void>
  class Own extends Coach {
    how: How | null = null
    answer(session: Session) { return super.respond(session) }
    override respond(session: Session) { return this.how === null ? super.respond(session) : this.how(this, session) }
  }
  const run = async (how: How, answers: Step[][], reports: string[]) => {
    const brain = Object.assign(new Own([...answers, text('Second.')]), { how: how as How | null })
    const call = await dial(brain)
    await call.user('q1')
    for (const [i, words] of reports.entries()) await call.heard(i + 1, words)
    brain.how = null
    const before = history(brain)
    await call.user('q2')
    expect(shown(brain.client.requests.at(-1)!)).toEqual([...before, 'user: q2'])
    await call.heard(ofKind(call.frames, 'SpeechStartFrame').length, 'Sec')
    expect(history(brain)).toEqual([...before, 'user: q2', 'model: Sec'])
    return before
  }

  test.each([true, false])('a line between the start of the answer and its going out, remember: %s', async (remember) => {
    const left = await run(async function* (brain, session) {
      const answer = brain.answer(session)
      const first = (await answer.next()).value as Speech
      yield* brain.sayLine('One moment.', { remember })
      yield first
      yield* answer
    }, [text('It is ', 'sunny.')], ['One', 'It is'])
    expect(left).toEqual(['user: q1', 'model: It is', ...(remember ? ['model: One'] : [])])
  })

  /** A filter that sends a start only when words pass, and makes chunks anew or not. */
  const lazy = (remake: (chunk: SpeechChunk) => SpeechChunk): How => async function* (brain, session) {
    let open = false
    for await (const speech of brain.answer(session)) {
      if (speech.type === 'speechStart') continue
      if (speech.type === 'speechEnd') {
        if (open) yield speech
        open = false
        continue
      }
      if (speech.text.includes('SECRET')) continue
      if (!open) yield new SpeechStart()
      open = true
      yield remake(speech)
    }
  }
  const two = () => [[chunk(say('SECRET one. ')), ...calls('lookup')], text('It is ', '42.')]
  test.each<[string, How, string]>([
    ['chunks as they came', lazy((speech) => speech), 'It is |42.'],
    ['each chunk made anew', lazy((speech) => new SpeechChunk(speech.text)), 'It is |42.'],
    ['one chunk made anew', lazy((speech) => (speech.text === '42.' ? new SpeechChunk('forty-two.') : speech)), 'It is |42.'],
  ])('the first answer blocked, the second under a start of the customer: %s', async (_, how, whole) => {
    const rest1 = ['user: q1', 'model: call:lookup', 'results: result:lookup']
    // Before the report, and after it.
    const brain = Object.assign(new Own(two()), { how })
    const call = await dial(brain)
    await call.user('q1')
    expect(history(brain)).toEqual([...rest1, `model: ${whole}`])
    expect(await run(how, two(), ['It is'])).toEqual([...rest1, 'model: It is'])
  })

  /** Stays a few events ahead of what it speaks, as a reader and a speaker with a queue between them, and makes everything anew. */
  const ahead = (change: (words: string) => string): How => async function* (brain, session) {
    const answer = brain.answer(session)
    const queue: Speech[] = []
    let more = true
    while (true) {
      while (more && queue.length < 4) {
        const step = await answer.next()
        more = step.done !== true
        if (step.done !== true) queue.push(step.value)
      }
      const speech = queue.shift()
      if (speech === undefined) return
      yield speech.type === 'speechStart' ? new SpeechStart() : speech.type === 'speechChunk' ? new SpeechChunk(change(speech.text)) : new SpeechEnd()
    }
  }
  test.each<[string, (words: string) => string]>([
    ['the same words', (words) => words],
    ['other words', (words) => words.toUpperCase()],
  ])('a filter that reads ahead and makes everything anew, %s: each report is on its own answer', async (_, change) => {
    const answers = [[chunk(say('Let me look. ')), ...calls('lookup')], text('It is ', '42.')]
    expect(await run(ahead(change), answers, ['Let', 'It is'])).toEqual(['user: q1', 'model: Let|call:lookup', 'results: result:lookup', 'model: It is'])
  })

  test('two answers with the same words, made anew: each has its own report', async () => {
    const answers = [[chunk(say('Okay then. ')), ...calls('lookup')], text('Okay then. ')]
    expect(await run(ahead((words) => words), answers, ['Okay', 'Okay then'])).toEqual(['user: q1', 'model: Okay|call:lookup', 'results: result:lookup', 'model: Okay then'])
  })

  test('a filter that checks each whole answer at its end: the blocked one goes, and the report is on the other', async () => {
    const whole: How = async function* (brain, session) {
      let words = ''
      for await (const speech of brain.answer(session)) {
        if (speech.type === 'speechChunk') words += speech.text
        if (speech.type !== 'speechEnd') continue
        if (!words.includes('SECRET')) yield* [new SpeechStart(), new SpeechChunk(words), new SpeechEnd()]
        words = ''
      }
    }
    const rest1 = ['user: q1', 'model: call:lookup', 'results: result:lookup']
    expect(await run(whole, two(), ['It is'])).toEqual([...rest1, 'model: It is'])
    const brain = Object.assign(new Own(two()), { how: whole as How | null })
    const call = await dial(brain)
    await call.user('q1')
    expect(history(brain)).toEqual([...rest1, 'model: It is |42.'])
  })

  test('a few words that an answer shares by chance do not make a speech its own', async () => {
    const how: How = async function* (brain, session) {
      const all: string[] = []
      for await (const speech of brain.answer(session)) if (speech.type === 'speechChunk') all.push(speech.text)
      yield* [new SpeechStart(), new SpeechChunk('No, I cannot say that'), new SpeechChunk('42.'), new SpeechEnd()]
    }
    const left = await run(how, two(), ['No'])
    expect(left).toEqual(['user: q1', 'model: No|call:lookup', 'results: result:lookup'])
  })

  /** One start of the customer's for the answer, with its chunks made anew, and a line whose chunk goes on as it came. */
  const together = (lineFirst: boolean, change: (words: string) => string): How => async function* (brain, session) {
    const line = async function* () {
      for await (const speech of brain.sayLine('Anything else?')) if (speech.type === 'speechChunk') yield speech
    }
    yield new SpeechStart()
    if (lineFirst) yield* line()
    for await (const speech of brain.answer(session)) if (speech.type === 'speechChunk') yield new SpeechChunk(change(speech.text))
    if (!lineFirst) yield* line()
    yield new SpeechEnd()
  }
  test.each([[true, 'as it was'], [false, 'as it was'], [true, 'in capitals'], [false, 'in capitals']] as const)(
    'an answer made anew and a line in one speech, line first: %s, %s: the answer stays', async (lineFirst, how) => {
      const change = (words: string) => (how === 'in capitals' ? words.toUpperCase() : words)
      const whole = change('It is 42. ')
      const heard = lineFirst ? `Anything else?${whole}` : `${whole}Anything else?`
      const left = await run(together(lineFirst, change), [text('It is ', '42. ')], [heard])
      expect(left).toHaveLength(2)
      expect(left[1]!.replace('|', '')).toContain(whole.trim())
    })

  const MORE = 'Is there anything else I can do for you today?'
  test.each<[string, How]>([
    ['all made anew', async function* (brain, session) {
      yield new SpeechStart()
      for (const part of [brain.answer(session), brain.sayLine(MORE)]) {
        for await (const speech of part) if (speech.type === 'speechChunk') yield new SpeechChunk(speech.text)
      }
      yield new SpeechEnd()
    }],
    ['the line first', async function* (brain, session) {
      yield new SpeechStart()
      for (const part of [brain.sayLine(MORE), brain.answer(session)]) {
        for await (const speech of part) if (speech.type === 'speechChunk') yield new SpeechChunk(speech.text)
      }
      yield new SpeechEnd()
    }],
    ['read ahead, and only the answer made anew', async function* (brain, session) {
      const all: Speech[] = []
      for await (const speech of brain.answer(session)) if (speech.type === 'speechChunk') all.push(new SpeechChunk(speech.text))
      for await (const speech of brain.sayLine(MORE)) if (speech.type === 'speechChunk') all.push(speech)
      yield* [new SpeechStart(), ...all, new SpeechEnd()]
    }],
  ])('a short answer and a longer line in one speech, %s: the answer stays', async (_, how) => {
    expect(await run(how, [text('Done. ')], ['Done.'])).toEqual(['user: q1', 'model: Done.'])
  })

  test.each<[string, string[], (words: string) => string, string]>([
    ['without its stars', ['It is *very* ', 'warm', '.'], (words) => words.replaceAll('*', ''), 'It is very warm.'],
    ['in capitals', ['It is ', 'warm. '], (words) => words.toUpperCase(), 'IT IS WARM. '],
    ['in other words', ['It is ', 'Dr. Who. '], (words) => words.replace('Dr. Who', 'the doctor'), 'It is the doctor. '],
    ['in words of its own', ['Yes', '.'], () => 'Sure ', 'Sure Sure '],
  ])('a cleaned answer and a longer line in one speech, %s: all of the answer stays', async (_, words, change, whole) => {
    const clean: How = async function* (brain, session) {
      yield new SpeechStart()
      for (const part of [brain.answer(session), brain.sayLine(MORE)]) {
        for await (const speech of part) if (speech.type === 'speechChunk') yield new SpeechChunk(change(speech.text))
      }
      yield new SpeechEnd()
    }
    const left = await run(clean, [text(...words)], [whole])
    expect(left.map((each) => each.replaceAll('|', ''))).toEqual(['user: q1', `model: ${whole}`])
  })

  test.each<[string, string[], (words: string) => string, string]>([
    ['numbers as words', ['It is ', '42.'], (words) => words.replace('42', 'forty-two'), 'It is forty-two.'],
    ['another language', ['It is ', 'warm.'], (words) => ({ 'It is ': 'यह ', 'warm.': 'गर्म है।' })[words] ?? words, 'यह गर्म है।'],
  ])('a filter that reads ahead and rewrites the answer, then a longer line, %s: the answer stays', async (_, words, change, whole) => {
    const how: How = async function* (brain, session) {
      const all: Speech[] = [new SpeechStart()]
      for (const part of [brain.answer(session), brain.sayLine(MORE)]) {
        for await (const speech of part) if (speech.type === 'speechChunk') all.push(new SpeechChunk(change(speech.text)))
      }
      yield* [...all, new SpeechEnd()]
    }
    const left = await run(how, [text(...words)], [whole])
    expect(left.map((each) => each.replaceAll('|', ''))).toEqual(['user: q1', `model: ${whole}`])
  })

  /** Sends a start, reads all of `parts`, and then speaks every chunk in other words, or only those that `change` changes. */
  const translated = (parts: (brain: Own, session: Session) => AsyncIterable<Speech>[], change: (words: string) => string | null): How =>
    async function* (brain, session) {
      yield new SpeechStart()
      const all: string[] = []
      for (const part of parts(brain, session)) for await (const speech of part) if (speech.type === 'speechChunk') all.push(speech.text)
      for (const words of all) {
        const other = change(words)
        if (other !== null) yield new SpeechChunk(other)
      }
      yield new SpeechEnd()
    }
  const DICTIONARY: Record<string, string> = { 'Warm. ': 'गर्म। ', 'Wait. ': 'रुको। ', [MORE]: 'और कुछ?', 'SECRET one. ': 'पहला। ' }
  const hindi = (words: string): string => DICTIONARY[words] ?? words

  test('a translator that sends its start before it reads the answer and a line: the answer stays', async () => {
    const how = translated((brain, session) => [brain.answer(session), brain.sayLine(MORE)], hindi)
    expect(await run(how, [text('Warm. ')], ['गर्म।'])).toEqual(['user: q1', 'model: गर्म।'])
  })

  test('of a line, two answers and another line, all translated in one speech, none that was heard is lost', async () => {
    const how = translated((brain, session) => [brain.sayLine('Wait. '), brain.answer(session), brain.sayLine(MORE)], hindi)
    const left = await run(how, two().map((answer, i) => (i === 0 ? answer : text('Warm. '))), ['रुको। पहला। गर्म।'])
    expect(left.join()).toContain('गर्म।')
    expect(left.join()).not.toContain('SECRET')
  })

  test('a line alone, in other words, is not kept, and is for no answer that has its own speech', async () => {
    const how: How = async function* (brain, session) {
      yield* brain.answer(session)
      for await (const speech of brain.sayLine(MORE)) {
        yield speech.type === 'speechStart' ? new SpeechStart() : speech.type === 'speechChunk' ? new SpeechChunk(hindi(speech.text)) : speech
      }
    }
    expect(await run(how, [text('Warm. ')], ['Warm.', 'और'])).toEqual(['user: q1', 'model: Warm.'])
  })

  // The line is longer, and has most words of the answer.
  const READY = 'Your table is ready for you. '
  const ASK = 'Is there anything else that you want for you or for your table today? '
  const pieces: [string, (words: string) => string[]][] = [
    ['whole', (words) => [words]], ['word by word', (words) => words.match(/\S+ ?/g)!], ['letter by letter', (words) => [...words]],
  ]
  test.each(pieces.flatMap(([how, cut]) => [true, false].flatMap((lineFirst) => [true, false].flatMap((startFirst) =>
    [true, false].map((joined) => [how, lineFirst, startFirst, joined, cut] as const)))))(
    'an answer and a line that shares its words, read ahead, %s, line first: %s, start first: %s, joined: %s: all that was heard is there',
    async (_, lineFirst, startFirst, joined, cut) => {
      const how: How = async function* (brain, session) {
        if (startFirst) yield new SpeechStart()
        const all: string[] = []
        const parts = [brain.answer(session), brain.sayLine(ASK)]
        for (const part of lineFirst ? parts.reverse() : parts) {
          for await (const speech of part) if (speech.type === 'speechChunk') all.push(speech.text)
        }
        if (!startFirst) yield new SpeechStart()
        for (const words of (joined ? [all.join('')] : all).flatMap(cut)) yield new SpeechChunk(words)
        yield new SpeechEnd()
      }
      const heard = lineFirst ? `${ASK}${READY}` : `${READY}${ASK}`
      expect(await run(how, [text(READY)], [heard])).toEqual(['user: q1', `model: ${heard}`])
    })

  test('a line and an answer, each in a speech of its own, read ahead and translated: each has its own report', async () => {
    const how: How = async function* (brain, session) {
      const all: Speech[] = []
      for (const part of [brain.sayLine('Wait. '), brain.answer(session)]) for await (const speech of part) all.push(speech)
      for (const speech of all) {
        yield speech.type === 'speechStart' ? new SpeechStart() : speech.type === 'speechChunk' ? new SpeechChunk(hindi(speech.text)) : new SpeechEnd()
      }
    }
    expect(await run(how, [text('Warm. ')], ['रुको।', 'गर्म।'])).toEqual(['user: q1', 'model: गर्म।'])
  })

  test('a line, an answer and a line, each translated in its own speech, read ahead, and the last cut off: the answer has its report', async () => {
    const how: How = async function* (brain, session) {
      const all: Speech[] = []
      for (const part of [brain.sayLine('Wait. '), brain.answer(session), brain.sayLine(MORE)]) for await (const speech of part) all.push(speech)
      for (const speech of all.slice(0, 6)) {
        yield speech.type === 'speechStart' ? new SpeechStart() : speech.type === 'speechChunk' ? new SpeechChunk(hindi(speech.text)) : new SpeechEnd()
      }
    }
    expect(await run(how, [text('Warm. ')], ['रुको।', 'गर्म।'])).toEqual(['user: q1', 'model: गर्म।'])
  })

  test('a translated line, and an answer that is blocked: not a word of the answer stays, with or without a report', async () => {
    const how: How = async function* (brain, session) {
      for await (const speech of brain.sayLine('Wait. ')) yield speech.type === 'speechStart' ? new SpeechStart() : speech.type === 'speechChunk' ? new SpeechChunk(hindi(speech.text)) : speech
      for await (const _ of brain.answer(session)) { /* blocked */ }
    }
    expect(await run(how, [text('SECRET.')], ['रुको।'])).toEqual(['user: q1'])
    const brain = Object.assign(new Own([text('SECRET.')]), { how })
    await (await dial(brain)).user('q1')
    expect(history(brain)).toEqual(['user: q1'])
  })

  test('a line and an answer translated together in one chunk: what went out stays', async () => {
    const how: How = async function* (brain, session) {
      const all: string[] = []
      for (const part of [brain.sayLine('Wait. '), brain.answer(session)]) for await (const speech of part) if (speech.type === 'speechChunk') all.push(speech.text)
      yield* [new SpeechStart(), new SpeechChunk(all.map(hindi).join('')), new SpeechEnd()]
    }
    expect(await run(how, [text('Warm. ')], ['रुको। गर्म।'])).toEqual(['user: q1', 'model: रुको। गर्म। '])
  })

  test('the caller cuts in at the first word of a line, which an answer that was read ahead has too: the answer goes', async () => {
    const how: How = async function* (brain, session) {
      const all: string[] = []
      for (const part of [brain.sayLine(ASK), brain.answer(session)]) for await (const speech of part) if (speech.type === 'speechChunk') all.push(speech.text)
      yield new SpeechStart()
      yield new SpeechChunk('Is ')
      await currentCall()!.turn!.race(never)
    }
    const brain = Object.assign(new Own([text('It is ready.')]), { how })
    const call = await dial(brain)
    await call.user('q1')
    await call.cut()
    expect(history(brain)).toEqual(['user: q1'])
  })

  test('of two answers that wait beside a line in other words, the first keeps them, and a line never does', async () => {
    const how: How = async function* (brain, session) {
      const all: string[] = []
      for (const part of [brain.sayLine('Wait. '), brain.sayLine(MORE), brain.answer(session)]) {
        for await (const speech of part) if (speech.type === 'speechChunk') all.push(speech.text)
      }
      yield* [new SpeechStart(), new SpeechChunk('गर्म। पहला।'), new SpeechEnd()]
    }
    expect(await run(how, two(), ['गर्म।'])).toEqual(['user: q1', 'model: गर्म। पहला।|call:lookup', 'results: result:lookup'])
  })

  test('words that nobody knows, before those of two lines: the first answer has the report, with all of them', async () => {
    const how: How = async function* (brain, session) {
      const all: string[] = []
      for (const part of [brain.answer(session), brain.sayLine('Wait. '), brain.sayLine(MORE)]) {
        for await (const speech of part) if (speech.type === 'speechChunk') all.push(speech.text)
      }
      // Only the second answer is in other words.
      yield* [new SpeechStart(), ...all.map((words) => new SpeechChunk(words === 'Warm. ' ? hindi(words) : words)), new SpeechEnd()]
    }
    const answers = [[chunk(say('Let me look. ')), ...calls('lookup')], text('Warm. ')]
    const heard = `Let me look. ${hindi('Warm. ')}Wait. ${MORE}`
    expect(await run(how, answers, [heard]))
      .toEqual(['user: q1', `model: ${heard}|call:lookup`, 'results: result:lookup'])
  })

  test('letter by letter under the start of a line that passed: the answer is whole', async () => {
    const how: How = async function* (brain, session) {
      const line = brain.sayLine('One moment. ')
      yield (await line.next()).value as Speech
      yield (await line.next()).value as Speech
      for await (const speech of brain.answer(session)) {
        if (speech.type === 'speechChunk') for (const letter of speech.text) yield new SpeechChunk(letter)
      }
      yield new SpeechEnd()
    }
    expect(await run(how, [text(READY)], ['One'])).toEqual(['user: q1', `model: ${READY}`])
  })

  test('nor does an answer keep them that began after the line', async () => {
    const how: How = async function* (brain, session) {
      const words: string[] = []
      for await (const speech of brain.sayLine(MORE)) if (speech.type === 'speechChunk') words.push(speech.text)
      yield* [new SpeechStart(), new SpeechChunk(words[0]!), new SpeechChunk(' गर्म।'), new SpeechEnd()]
      // Blocked: not a word of it goes out.
      for await (const _ of brain.answer(session)) { /* dropped */ }
    }
    expect(await run(how, [text('SECRET.')], [`${MORE} गर्म।`])).toEqual(['user: q1'])
  })

  test('a word of the answer that a later line has too stays with the answer', async () => {
    const how: How = async function* (brain, session) {
      yield new SpeechStart()
      for (const part of [brain.answer(session), brain.sayLine('Milk and sugar and all that, or anything else today?')]) {
        for await (const speech of part) if (speech.type === 'speechChunk') yield new SpeechChunk(speech.text.replace('&', 'and'))
      }
      yield new SpeechEnd()
    }
    const left = await run(how, [text('Bring ', 'tea ', '& ', 'milk. ')], ['Bring tea and milk.'])
    expect(left.map((each) => each.replaceAll('|', ''))).toEqual(['user: q1', 'model: Bring tea and milk.'])
  })

  test.each<[string, string[], (words: string) => string]>([
    ['in capitals', ['It ', 'is ', 'warm.'], (words) => words.toUpperCase()],
    ['Hindi without its danda', ['यह ', 'गर्म ', 'है।'], (words) => words.replace('।', '')],
  ])('the first answer blocked, the second cleaned under a start of the customer, %s', async (_, words, change) => {
    const how = lazy((speech) => new SpeechChunk(change(speech.text)))
    const heard = words.map(change).join('')
    expect(await run(how, [[chunk(say('SECRET one. ')), ...calls('lookup')], text(...words)], [heard]))
      .toEqual(['user: q1', 'model: call:lookup', 'results: result:lookup', `model: ${heard}`])
  })

  test('chunks without a letter stay with the words around them, and so do ours', async () => {
    const how: How = async function* (brain, session) {
      const line = brain.sayLine('One moment. ')
      yield (await line.next()).value as Speech
      yield (await line.next()).value as Speech
      for await (const speech of brain.answer(session)) {
        if (speech.type === 'speechChunk') yield speech.text === 'moment' ? speech : new SpeechChunk(` ${speech.text}`)
      }
      yield new SpeechEnd()
    }
    expect(await run(how, [text('A', '!', 'moment', '?')], ['One'])).toEqual(['user: q1', 'model:  A !moment ?'])
  })

  test.each([
    ['the first empty', ['', '42.'], ['model: call:lookup', 'results: result:lookup', 'model: 42.']],
    ['a space before the later one', ['It is', ' 42.'], ['model: call:lookup', 'results: result:lookup', 'model: It is 42.']],
    ['the later one empty', ['It is', ''], ['model: call:lookup', 'results: result:lookup', 'model: It is']],
  ])('reports of two such speeches, %s', async (_, reports, left) => {
    const how: How = async function* (brain, session) {
      for await (const speech of brain.answer(session)) {
        if (speech.type === 'speechChunk' && !speech.text.includes('SECRET')) yield* [new SpeechStart(), speech, new SpeechEnd()]
      }
    }
    expect(await run(how, two(), reports)).toEqual(['user: q1', ...left])
  })

  test('empty reports of two such speeches that come a turn late take no later answer', async () => {
    const brain = Object.assign(new Own([...two(), text('Second.')]), { how: async function* (self: Own, session: Session) {
      for await (const speech of self.answer(session)) {
        if (speech.type === 'speechChunk' && !speech.text.includes('SECRET')) yield* [new SpeechStart(), speech, new SpeechEnd()]
      }
    } as How | null })
    const call = await dial(brain)
    await call.user('q1')
    brain.how = null
    await call.user('q2')
    await call.heard(1, '')
    await call.heard(2, '')
    expect(history(brain)).toEqual(['user: q1', 'model: call:lookup', 'results: result:lookup', 'user: q2', 'model: Second.'])
  })

  test.each([
    ['spaces around the words', ['  It is ', ' 42.  ']],
    ['most of the words, and one changed', ['It is ', '42?']],
    ['many words after a first that both answers have', ['one ', 'It is ', '42.']],
  ])('the second answer made anew under a start of the customer, %s: it is the one', async (_, words) => {
    const how: How = async function* (brain, session) {
      for await (const _ of brain.answer(session)) { /* only read */ }
      yield* [new SpeechStart(), ...words.map((each) => new SpeechChunk(each)), new SpeechEnd()]
    }
    const answers = [[chunk(say('SECRET one. ')), ...calls('lookup')], text('It is ', 'one 42.')]
    expect(await run(how, answers, ['It'])).toEqual(['user: q1', 'model: call:lookup', 'results: result:lookup', 'model: It'])
  })

  test('a start that goes out after another report was handled is known', async () => {
    const { promise, resolve } = gate()
    class Greeting extends Own { override greet(): string { return 'Welcome.' } }
    const brain = new Greeting([text('Never heard.'), text('Second.')])
    brain.how = async function* (self, session) {
      await self.answer(session).next()
      await promise
      yield new SpeechStart()
      await currentCall()!.turn!.race(never)
    }
    const call = await dial(brain)
    await call.user('q1')
    await call.heard(1, 'Welcome')
    resolve()
    await rest()
    await call.heard(2, '')
    await call.cut()
    brain.how = null
    await call.user('q2')
    await call.heard(3, 'Sec')
    expect(history(brain)).toEqual(['user: q1', 'model: Welcome', 'user: q2', 'model: Sec'])
  })

  test('a blocked answer, then a remembered line whose start the customer made', async () => {
    const left = await run(async function* (brain, session) {
      for await (const _ of brain.answer(session)) { /* blocked */ }
      for await (const speech of brain.sayLine('I cannot say.', { remember: true })) yield speech.type === 'speechStart' ? new SpeechStart() : speech
    }, [text('SECRET.')], ['I cannot'])
    expect(left).toEqual(['user: q1', 'model: I cannot'])
  })

  test('two speeches of the customer for the second answer: neither is for the blocked first', async () => {
    const left = await run(async function* (brain, session) {
      for await (const speech of brain.answer(session)) {
        if (speech.type === 'speechChunk' && !speech.text.includes('SECRET')) yield* [new SpeechStart(), speech, new SpeechEnd()]
      }
    }, two(), ['It is', '42.'])
    expect(left).toEqual(['user: q1', 'model: call:lookup', 'results: result:lookup', 'model: It is 42.'])
  })

  test('reports of two such speeches that come a turn late take no later answer', async () => {
    const brain = Object.assign(new Own([...two(), text('Second.'), text('Third.')]), { how: async function* (self: Own, session: Session) {
      for await (const speech of self.answer(session)) {
        if (speech.type === 'speechChunk' && !speech.text.includes('SECRET')) yield* [new SpeechStart(), speech, new SpeechEnd()]
      }
    } as How | null })
    const call = await dial(brain)
    await call.user('q1')
    brain.how = null
    await call.user('q2')
    await call.heard(1, 'It is ')
    await call.heard(2, '42')
    await call.user('q3')
    await call.heard(3, 'Sec')
    await call.heard(4, 'Thi')
    expect(history(brain)).toEqual(['user: q1', 'model: call:lookup', 'results: result:lookup', 'model: It is 42', 'user: q2', 'model: Sec', 'user: q3', 'model: Thi'])
  })

  test('the late report of a greeting between the start of a line and its words is not lost', async () => {
    class Greeting extends Own { override greet(): string { return 'Welcome in.' } }
    const brain = new Greeting([text('Second.')])
    const call = await dial(brain)
    brain.how = async function* (self) {
      const line = self.sayLine('One moment.', { remember: true })
      yield (await line.next()).value as Speech
      await call.heard(1, 'Welcome')
      yield* line
    }
    await call.user('q1')
    // As in Python the line takes it, being the first that waits.
    expect(history(brain)).toEqual(['user: q1', 'model: Welcome'])
  })

  test('a line whose report comes before its words is not in the conversation, and leaves no empty message', async () => {
    const brain = new Own([text('Second.')])
    const call = await dial(brain)
    brain.how = async function* (self) {
      const line = self.sayLine('Shall I book it?', { remember: true })
      yield (await line.next()).value as Speech
      await call.heard(1, '')
      yield* line
    }
    await call.user('q1')
    expect(history(brain)).toEqual(['user: q1'])
  })

  test('half an emoji that waited for its other half did not go out', async () => {
    const brain = Object.assign(new Own([[chunk(say('Yes ')), chunk(say('\ud83d')), () => never]]), {
      how: async function* (self: Own, session: Session) {
        const line = self.sayLine('One moment. ')
        yield (await line.next()).value as Speech
        yield (await line.next()).value as Speech
        for await (const speech of self.answer(session)) if (speech.type === 'speechChunk') yield speech
      } as How,
    })
    const call = await dial(brain)
    await call.user('q1')
    await call.cut()
    expect(history(brain)).toEqual(['user: q1', 'model: Yes '])
  })
})

describe('sessionContext around the brain stays in the call', () => {
  test.each(['respond', 'onFinalize'])('%s', async (where) => {
    class Logged extends Coach {
      override async *respond(session: Session): AsyncGenerator<Speech, void, void> {
        const answer = super.respond(session)
        const next = () => answer.next()
        while (true) {
          const step = await (where === 'respond' ? sessionContext('mine', next, { agentId: 'a' }) : next())
          if (step.done === true) return
          yield step.value
        }
      }
      override onFinalize(...args: Parameters<Coach['onFinalize']>) {
        const run = () => super.onFinalize(...args)
        return where === 'onFinalize' ? sessionContext('mine', run) : run()
      }
    }
    const brain = new Logged([text('First answer.'), text('Second.')])
    const line = await dial(brain)
    await line.user('q1')
    await line.cut()
    await line.heard(1, 'First')
    await line.user('q2')
    await line.heard(2, 'Sec')
    expect(history(brain)).toEqual(['user: q1', 'model: First', 'user: q2', 'model: Sec'])
  })
})

describe('A2: two calls on one brain', () => {
  test('a finalize is for the speech of its own call, also when the old call never got its own', async () => {
    const brain = new Coach([text('Answer 1.'), text('Answer 2.')])
    const old = await dial(brain)
    await old.user('q1')
    await old.adapter.close()
    const now = await dial(brain)
    await now.user('q2')
    await now.heard(1, 'Answer')
    expect(history(brain)).toEqual(['user: q1', 'model: Answer 1.', 'user: q2', 'model: Answer'])
  })

  test('the greeting of the new call is the greeting, while speech of the old one waits', async () => {
    class Greeting extends Coach { override greet(): string { return 'Welcome.' } }
    const brain = new Greeting([text('Answer 1.')])
    const old = await dial(brain)
    await old.user('q1')
    const now = await dial(brain)
    await now.heard(1, 'Welcome')
    expect(history(brain)).toEqual(['user: q1', 'model: Answer 1.', 'model: Welcome'])
  })

  test('both live, each gets its own, whichever comes first', async () => {
    const brain = new Coach([text('For A.'), text('For B.'), text('A again.')])
    const [a, b] = [await dial(brain), await dial(brain)]
    await a.user('a1')
    await b.user('b1')
    await a.user('a2')
    await b.heard(1, 'For')
    await a.heard(2, 'For A')
    await a.heard(1, 'A')
    expect(history(brain)).toEqual(['user: a1', 'model: For A', 'user: b1', 'model: For', 'user: a2', 'model: A'])
  })

  test('a finalize that is handled after its call has closed still finds its speech', async () => {
    const { promise, resolve } = gate()
    class Saving extends Coach {
      override async onFinalize(...args: Parameters<Coach['onFinalize']>): Promise<void> {
        await promise
        await super.onFinalize(...args)
      }
    }
    const brain = new Saving([text('Answer 1.')])
    const line = await dial(brain)
    await line.user('q1')
    const handled = line.heard(1, 'Ans')
    const closed = line.adapter.close()
    resolve()
    await Promise.all([handled, closed])
    expect(history(brain)).toEqual(['user: q1', 'model: Ans'])
  })
})

describe('A3: a finalize while the answer still runs', () => {
  /** An answer that waits after its first words, a finalize there, and the rest. */
  const early = async (before: Step[], words: string, after: Step[], ...more: Step[][]) => {
    const { promise, resolve } = gate()
    const brain = new Coach([[...before, () => promise, ...after], ...more])
    const line = await dial(brain)
    await line.user('q1')
    await line.heard(1, words)
    resolve()
    await rest()
    return { brain, line }
  }

  test.each<[string, Step[], string, Step[], string[]]>([
    ['later words are not heard', text('One. ').slice(0, 1), 'One', text('Two. ', 'Three.'), ['user: q1', 'model: One']],
    ['nor when all of the first ones were', text('One. ').slice(0, 1), 'One. ', text('Two.'), ['user: q1', 'model: One. ']],
    ['nor when nothing was', text('One. ').slice(0, 1), '', text('Two.'), ['user: q1']],
    ['nor words that were held back', [chunk(say('One. default'))], 'One', text(' setting.'), ['user: q1', 'model: One']],
    ['calls and thoughts stay', [chunk(say('One. '))], 'One', [chunk(say('Two. '), think('hm'), call('ping'), say('Three.')), done()],
      ['user: q1', 'model: One|(hm)|call:ping', 'results: result:ping']],
    ['a leaked call brings nothing back', [chunk(say('A long story. '))], 'A', [chunk(say('default_api:ping'), call('ping')), done()],
      ['user: q1', 'model: A|call:ping', 'results: result:ping']],
    ['nor when nothing was heard before it', [chunk(think('hm'), say('A story. '))], '', [chunk(say('default_api:ping'), call('ping')), done()],
      ['user: q1', 'model: (hm)|call:ping', 'results: result:ping']],
  ])('%s', async (_, before, words, after, left) => {
    expect(history((await early(before, words, after)).brain)).toEqual(left)
  })

  test('it leaves what the same finalize leaves at the end', async () => {
    const before = [chunk(think('hm'), say('One. '))]
    const after = [chunk(say('Two. ')), chunk(call('ping')), chunk(say('Three.')), done()]
    const { brain } = await early(before, 'One', after)
    const late = new Coach([[...before, ...after]])
    const line = await dial(late)
    await line.user('q1')
    await line.heard(1, 'One')
    expect(history(brain)).toEqual(history(late))
  })

  test('the next request of the same turn has only what was heard, and its own speech counts', async () => {
    const { brain, line } = await early([chunk(say('One. '))], 'One', [chunk(say('Two. ')), ...calls('lookup')], text('It is 42.'))
    expect(shown(brain.client.requests[1]!)).toEqual(['user: q1', 'model: One|call:lookup', 'results: result:lookup'])
    expect(history(brain).at(-1)).toBe('model: It is 42.')
    await line.heard(2, 'It is')
    expect(history(brain)).toEqual(['user: q1', 'model: One|call:lookup', 'results: result:lookup', 'model: It is'])
  })

  test('nor does an interruption after it bring words back', async () => {
    const { brain, line } = await early([chunk(say('One. '))], 'One', [chunk(say('Two. ')), never])
    await line.cut()
    expect(history(brain)).toEqual(['user: q1', 'model: One'])
  })
})

test('A4: what a tool changes later in its result does not change what the model was told', async () => {
  const rows = [{ name: 'tea' }]
  const cart = tool({ name: 'cart', description: '', run: () => rows })
  const session = { canReportSteps: false } as Session
  const google = { candidates: [{ content: { parts: [{ functionCall: { name: 'cart', args: {} } }] }, finishReason: 'STOP' }] }
  const item = { type: 'function_call', call_id: 'c', name: 'cart', arguments: '{}' }
  async function* events(list: unknown[]) { yield* list }
  class Gemini extends GeminiBrain { override get tools() { return [cart] } }
  class OpenAI extends OpenAIBrain { override get tools() { return [cart] } }
  const brains = [
    new Gemini({ client: { models: { generateContentStream: async () => events([google]) } } as never, systemInstruction: '' }),
    new OpenAI({
      model: 'a-model', systemInstruction: '',
      client: { responses: { create: async () => events([{ type: 'response.output_item.done', item }, { type: 'response.completed', response: {} }]) } } as never,
    }),
  ]
  for (const brain of brains) {
    await ask(brain as never, 'q1', session)
    const told = JSON.stringify(historyOf(brain).at(-1))
    expect(told).toContain('tea')
    rows[0]!.name = 'milk'
    rows.push({ name: 'more' })
    expect(JSON.stringify(historyOf(brain).at(-1))).toBe(told)
    rows.splice(0, 9, { name: 'tea' })
  }
})
