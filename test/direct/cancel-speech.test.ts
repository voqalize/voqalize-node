/**
 * Python's `direct/test_cancel_speech.py`: a brain takes its own speech back. Python drives real
 * sessions over a socket with its conformance driver. Here `FakeVoqalize` honours the cancel over the
 * runner and the adapter, without a socket; the socket is the business of the hosting tests.
 *
 * Not ported: `speech_start_equality_ignores_the_minted_id`, for the most part. JavaScript has no
 * `==` for objects. What is left of it: the constructor takes no id.
 */
import { expect, expectTypeOf, test } from 'vitest'
import { Brain, Finalize, SpeechChunk, SpeechEnd, SpeechStart, type Session, type Turn, type UserMessage } from '../../src/index.ts'
import type { TurnObs } from '../../src/conformance/driver.ts'
import { REQUEST_TIMEOUT_MS } from '../../src/session.ts'
import { ofKind, textOf } from '../support/adapter.ts'
import { FakeVoqalize } from '../support/voqalize.ts'

const OPENING = 'Good question. '
const FLAGGED = 'The answer is 42. '
const TAIL = 'NEVER_ON_THE_WIRE'
const CORRECTION = "Let's think about it differently."

/** Cancels what it said, by script, and says what came back. The verb is the user's message. */
class GuardrailBrain extends Brain {
  starts: SpeechStart[] = []
  results: Finalize[] = []
  finalized: Finalize[] = []
  #waiting: { id: number; resolve: () => void }[] = []

  override async greet() {
    return 'hello'
  }

  override async *onUserMessage(session: Session, msg: UserMessage, _turn: Turn) {
    const [verb, arg = ''] = msg.text.split(/ (.*)/s)
    const start = new SpeechStart()

    if (verb === 'flag' || verb === 'flag-twice' || verb === 'flag-unanswered') {
      this.starts.push(start)
      yield start
      yield new SpeechChunk(OPENING)
      yield new SpeechChunk(FLAGGED)
      try {
        this.results.push(await session.cancelSpeech(start.speechId))
        if (verb === 'flag-twice') this.results.push(await session.cancelSpeech(start.speechId))
      } catch (error) {
        // Not closed by the cancel, so closed here, as any speech is.
        yield new SpeechEnd()
        yield* say(`unanswered: ${(error as Error).message}`)
        return
      }
      // The model has not noticed yet; the SDK must drop all of this.
      yield new SpeechChunk(TAIL)
      yield new SpeechEnd()
      yield* say(CORRECTION)
    } else if (verb === 'guard-unanswered') {
      // The guardrail runs beside the turn, and the model ends the speech while the cancel waits.
      this.starts.push(start)
      yield start
      yield new SpeechChunk(FLAGGED)
      const guard = session.cancelSpeech(start.speechId)
      await null
      yield new SpeechEnd()
      try {
        await guard
      } catch (error) {
        yield* say(`unanswered: ${(error as Error).message}`)
      }
    } else if (verb === 'lag') {
      // The guardrail is a sentence behind: it flags the first while the second is streaming.
      const second = new SpeechStart()
      this.starts.push(start, second)
      yield start
      yield new SpeechChunk(OPENING)
      yield new SpeechEnd()
      yield second
      yield new SpeechChunk(FLAGGED)
      this.results.push(await session.cancelSpeech(start.speechId))
      await this.#finalizeOf(second.speechId!)
      yield new SpeechChunk(TAIL)
      yield new SpeechEnd()
      yield* say(CORRECTION)
    } else if (verb === 'say') {
      this.starts.push(start)
      yield start
      yield new SpeechChunk(arg)
      yield new SpeechEnd()
    } else if (verb === 'late') {
      this.results.push(await session.cancelSpeech(Number(arg)))
      yield* say('late')
    } else {
      let outcome = 'no error'
      try {
        await session.cancelSpeech(verb === 'unknown' ? 999 : start.speechId)
      } catch (error) {
        outcome = String(error)
      }
      yield* say(outcome)
    }
  }

  override async onFinalize(_session: Session, fin: Finalize) {
    this.finalized.push(fin)
    for (const { id, resolve } of this.#waiting) if (id === fin.speechId) resolve()
  }

  #finalizeOf(id: number): Promise<void> {
    if (this.finalized.some((fin) => fin.speechId === id)) return Promise.resolve()
    return new Promise((resolve) => void this.#waiting.push({ id, resolve }))
  }
}

function* say(text: string) {
  yield new SpeechStart()
  yield new SpeechChunk(text)
  yield new SpeechEnd()
}

async function open() {
  const brain = new GuardrailBrain()
  const driver = new FakeVoqalize(brain)
  // A cut in the middle: the user heard the opening and not the flagged text.
  driver.heardOnCancel = (unit) => unit.texts[0] ?? ''
  await driver.startSession()
  return { brain, driver }
}

const spoken = (turn: TurnObs) => turn.units.map((unit) => unit.text).join('')
const ends = (driver: FakeVoqalize, id: number) => ofKind(driver.log, 'SpeechEndFrame').filter((f) => f.speechId === BigInt(id))
const fin = (speechId: number, heard: string, generated: string) => new Finalize({ speechId, heard, generated })

test('cancel returns the unit\'s finalize and on_finalize still fires', async () => {
  const { brain, driver } = await open()
  const turn = await driver.userSays('flag')
  const id = brain.starts[0]!.speechId!
  expect(id).toBe(2)
  const expected = fin(id, OPENING, OPENING + FLAGGED)
  expect(brain.results).toEqual([expected])
  expect(brain.results[0]!.interrupted).toBe(true)
  expect(brain.finalized.filter((f) => f.speechId === id)).toEqual([expected])
  expect(turn.units.map((unit) => unit.text)).toEqual([OPENING + FLAGGED, CORRECTION])
  expect(turn.completed).toBe(true)
})

test('nothing the generator yields after the cancel reaches the wire', async () => {
  const { brain, driver } = await open()
  await driver.userSays('flag')
  const id = brain.starts[0]!.speechId!
  expect(driver.cancels.map((f) => f.speechId)).toEqual([BigInt(id)])
  expect(ends(driver, id)).toEqual([])
  expect(textOf(driver.log)).not.toContain(TAIL)
})

test('cancelling an earlier unit also closes the one still streaming', async () => {
  const { brain, driver } = await open()
  const turn = await driver.userSays('lag')
  const [first, second] = brain.starts.map((start) => start.speechId!) as [number, number]
  expect(brain.results).toEqual([fin(first, OPENING, OPENING)])
  expect(brain.finalized.filter((f) => f.speechId === second)).toEqual([fin(second, '', FLAGGED)])
  expect(ends(driver, second)).toEqual([])
  expect(textOf(driver.log)).not.toContain(TAIL)
  expect(turn.units.map((unit) => unit.text)).toEqual([OPENING, FLAGGED, CORRECTION])
  expect(turn.completed).toBe(true)
})

test('a second cancel answers from memory and sends nothing', async () => {
  const { brain, driver } = await open()
  await driver.userSays('flag-twice')
  expect(brain.results).toHaveLength(2)
  expect(brain.results[0]).toEqual(brain.results[1])
  expect(ofKind(driver.log, 'SpeechCancelFrame')).toHaveLength(1)
})

test('a cancel after playout returns the finalize already sent', async () => {
  const { brain, driver } = await open()
  await driver.userSays('say all of it')
  const played = brain.starts[0]!.speechId!
  const turn = await driver.userSays(`late ${played}`)
  expect(brain.results).toEqual([fin(played, 'all of it', 'all of it')])
  expect(brain.results[0]!.interrupted).toBe(false)
  expect(driver.cancels).toEqual([])
  expect(spoken(turn)).toBe('late')
})

test('an id this session never opened is refused locally', async () => {
  const { driver } = await open()
  expect(spoken(await driver.userSays('unknown'))).toBe('RangeError: cancel_speech: speech 999 was never opened by this session')
  expect(driver.cancels).toEqual([])
})

test('a speech start not yet yielded has no id', async () => {
  const { driver } = await open()
  expect(spoken(await driver.userSays('unminted'))).toMatch(/^RangeError: cancel_speech: this SpeechStart has no speech_id/)
  expect(driver.cancels).toEqual([])
})

test('a voqalize without the capability is refused before sending', async () => {
  const driver = new FakeVoqalize(new GuardrailBrain())
  driver.capabilities.clear()
  await driver.startSession()
  const turn = await driver.userSays('unknown')
  expect(spoken(turn)).toMatch(/^Unsupported: cancel_speech: .*'speech_cancel'/)
  expect(driver.cancels).toEqual([])
})

test.each([
  ['an unanswered cancel times out and the turn goes on', 'flag-unanswered'],
  ['an end held back for an unanswered cancel is sent after all', 'guard-unanswered'],
])('%s', async (_name, verb) => {
  const { driver } = await open()
  // Advertised at the start, then not honoured: no Finalize comes back.
  driver.capabilities.clear()
  const turn = await driver.userSays(verb, REQUEST_TIMEOUT_MS)
  expect(driver.cancels).toHaveLength(1)
  const cut = turn.units[0]!
  expect([cut.ended, cut.cancelled]).toEqual([true, false])
  expect(ends(driver, cut.speechId)).toHaveLength(1)
  expect(turn.units.at(-1)!.text).toMatch(/^unanswered: cancel_speech: Voqalize did not finalize/)
  expect(turn.completed).toBe(true)
})

test('the id is minted, never chosen', () => {
  expectTypeOf(SpeechStart).constructorParameters.toEqualTypeOf<[]>()
  expect(new SpeechStart()).toEqual(new SpeechStart())
})
