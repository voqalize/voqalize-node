/** `VoqalizeDriver`: what it sends, what it records, and when it stops to wait. The brain here is the test itself. */
import { afterEach, beforeEach, expect, test } from 'vitest'
import { checkSpeechIdsMonotonic } from '../../src/conformance/checks.ts'
import type { DirectConnection } from '../../src/conformance/connection.ts'
import { VoqalizeDriver, type Turn } from '../../src/conformance/driver.ts'
import { ConnectionClosed } from '../../src/conformance/errors.ts'
import {
  ConfigureFrame, ErrorFrame, InterruptionFrame, RTVIFrame, SpeechCancelFrame, SpeechChunkFrame, SpeechEndFrame, SpeechStartFrame,
  TurnStepFrame, type Frame,
} from '../../src/wire/frames.ts'
import { WireSerializer } from '../../src/wire/serializer.ts'
import { Capability, ErrorCode, RTVIType } from '../../src/wire/vocabulary.ts'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import { advance, rest } from '../support/adapter.ts'
import { driverOf, playOut, type BrainUnderTest } from '../support/kit.ts'
import { watch } from '../support/net.ts'
import { captureLogs } from '../support/session.ts'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => void (logs = captureLogs()))
afterEach(() => logs.stop())

const codec = new WireSerializer()
const start = (speechId: number, turnId: number) => new SpeechStartFrame({ speechId: BigInt(speechId), turnId: BigInt(turnId) })
const chunk = (speechId: number, text: string) => new SpeechChunkFrame({ speechId: BigInt(speechId), text })
const end = (speechId: number) => new SpeechEndFrame({ speechId: BigInt(speechId) })
const cancel = (speechId: number) => new SpeechCancelFrame({ speechId: BigInt(speechId) })
const unit = (speechId: number, turnId: number, ...texts: string[]): Frame[] =>
  [start(speechId, turnId), ...texts.map((text) => chunk(speechId, text)), end(speechId)]

/** What the driver sent, one short line each. */
function told(frame: Frame): string {
  const { frame: name, ...fields } = frame
  const values = Object.values(fields).map((value) =>
    typeof value === 'bigint' ? String(value) : value instanceof Set ? [...value].join('+') : JSON.stringify(value))
  return [name.replace(/Frame$/, ''), ...values].join(' ')
}

class Peer {
  readonly clock = new FakeClock()
  readonly sent: string[] = []
  readonly driver: VoqalizeDriver
  /** Answers what the driver sends, at once. */
  answer: (frame: Frame) => readonly (Frame | Uint8Array)[] = () => []
  readonly #inbox: Uint8Array[] = []
  #closed: Error | null = null
  #arrived = Promise.withResolvers<void>()

  constructor() {
    const connection = {
      connect: async () => {},
      sendPayload: async (payload: Uint8Array) => {
        if (this.#closed !== null) throw this.#closed
        const frame = codec.deserialize(payload)
        this.sent.push(told(frame))
        this.says(...this.answer(frame))
      },
      recvPayload: async () => {
        while (this.#inbox.length === 0) {
          if (this.#closed !== null) throw this.#closed
          this.#arrived = Promise.withResolvers()
          await this.#arrived.promise
        }
        return this.#inbox.shift()!
      },
      close: async () => this.hangUp(1000),
    }
    this.driver = VoqalizeDriver.withClock(this.clock, connection as unknown as DirectConnection, { sessionId: 's' })
  }

  static async open(): Promise<Peer> {
    const peer = new Peer()
    await peer.driver.open()
    return peer
  }

  /** The brain says this now, and the driver has read it before any time passes. */
  async tells(...frames: readonly (Frame | Uint8Array)[]): Promise<void> {
    this.says(...frames)
    await rest()
  }

  says(...frames: readonly (Frame | Uint8Array)[]): void {
    for (const frame of frames) this.#inbox.push(frame instanceof Uint8Array ? frame : codec.serialize(frame))
    this.#arrived.resolve()
  }

  hangUp(code: number, reason = ''): void {
    this.#closed ??= new ConnectionClosed({ code, reason, failure: null }, false)
    this.#arrived.resolve()
  }

  play<T>(work: Promise<T>): Promise<T> {
    return playOut(this.clock, work)
  }

  /** What was sent since the last time. */
  news(): string[] {
    return this.sent.splice(0)
  }
}

/** A brain that answers each turn with these pieces, and the greeting with "hello". */
const speaking = (peer: Peer, ...texts: string[]): void => {
  let id = 1
  peer.answer = (frame) => {
    if (frame.frame === 'SessionStartFrame') return unit(id++, 1, 'hello')
    if (frame.frame !== 'UserMessageFrame' && frame.frame !== 'UserIdleFrame') return []
    return texts.flatMap((text) => unit(id++, Number(frame.turnId), text))
  }
}

// ─── Turns ───────────────────────────────────────────────────────────────────

test('the start of a call: turn 1, all that Voqalize can do, and the greeting is told to be heard after a pause', async () => {
  const peer = await Peer.open()
  speaking(peer)
  const greeting = await peer.play(peer.driver.startSession({ init: { a: 1 } }))
  expect(greeting).toMatchObject({ turnId: 1, completed: true, interrupted: false, heard: null, text: 'hello' })
  expect(peer.clock.now()).toBe(250)
  expect(peer.sent).toEqual([
    'SessionStart "s" 1 {"a":1} "{\\"a\\":1}" 3 speech_cancel+string_config+turn_steps+redial+late', 'Finalize 1 "hello"',
  ])
})

test('a start with other options', async () => {
  const peer = await Peer.open()
  speaking(peer)
  peer.driver.capabilities.clear()
  await peer.play(peer.driver.startSession({ init: null, finalizeGreeting: false, quietForMs: 40 }))
  expect(peer.clock.now()).toBe(40)
  expect(peer.sent).toEqual(['SessionStart "s" 1 {} "{}" 3 '])
})

test('no greeting: null after its own time', async () => {
  const peer = await Peer.open()
  expect(await peer.play(peer.driver.startSession())).toBeNull()
  expect(peer.clock.now()).toBe(3_000)
  peer.says(start(1, 1)) // begun and not ended is no greeting either
  expect(await peer.play(peer.driver.startSession({ greetingTimeoutMs: 100 }))).toBeNull()
})

test('each turn has the next id, and each piece of its speech is told to be heard, the oldest first', async () => {
  const peer = await Peer.open()
  speaking(peer, 'one', 'two')
  await peer.play(peer.driver.startSession())
  peer.news()
  const turn = await peer.play(peer.driver.userSays('hi', { language: 'de' }))
  expect(turn).toMatchObject({ turnId: 2, completed: true, text: 'one two' })
  expect(peer.news()).toEqual(['UserMessage 2 "hi" "de"', 'Finalize 2 "one"', 'Finalize 3 "two"'])
  await peer.play(peer.driver.userIdle())
  expect(peer.news()[0]).toBe('UserIdle 3 1 30000')
  await peer.play(peer.driver.userIdle({ level: 3, idleMs: 9, finalize: false }))
  expect(peer.news()).toEqual(['UserIdle 4 3 9'])
  expect(peer.driver.nextTurn()).toBe(5)
  await peer.play(peer.driver.userSays('late', { finalize: false }))
  expect(peer.news()).toEqual(['UserMessage 6 "late" ""'])
})

test('speech without a word is told to be heard as nothing, and open speech is not told at all', async () => {
  const peer = await Peer.open()
  peer.answer = (f) => (f.frame === 'UserMessageFrame' ? [start(2, 2), chunk(2, 'open'), ...unit(1, 2)] : [])
  const turn = await peer.play(peer.driver.userSays('hi'))
  expect(turn).toMatchObject({ completed: false, text: 'open' })
  expect(peer.sent.slice(1)).toEqual(['Finalize 1 ""'])
  // The time limit first, and then the quiet.
  expect(peer.clock.now()).toBe(5_250)
})

test('a turn is over when the brain has been quiet: any message begins the quiet again', async () => {
  const peer = await Peer.open()
  const turn = watch(peer.driver.userSays('hi'))
  await rest()
  await peer.tells(...unit(1, 2, 'a'))
  await advance(peer.clock, 249)
  await peer.tells(new TurnStepFrame({ turnId: 2n, kind: 'model', name: 'm' }))
  await advance(peer.clock, 249)
  expect(turn.state).toBe('pending')
  await advance(peer.clock, 1)
  expect(turn.state).toBe('resolved')
  expect(peer.driver.steps).toHaveLength(1)
})

test.each([0, 100, 249])('speech that begins %s ms after the last belongs to the turn, however long its first words take', async (gap) => {
  const peer = await Peer.open()
  const turn = peer.driver.userSays('hi')
  const seen = watch(turn)
  await rest()
  await peer.tells(...unit(1, 2, 'Let me check.'))
  await advance(peer.clock, gap)
  await peer.tells(start(2, 2))
  await advance(peer.clock, 2_000)
  expect(seen.state).toBe('pending')
  await peer.tells(chunk(2, 'It is open.'), end(2))
  await advance(peer.clock, 250)
  expect(await turn).toMatchObject({ completed: true, text: 'Let me check. It is open.' })
  expect(peer.sent.slice(1)).toEqual(['Finalize 1 "Let me check."', 'Finalize 2 "It is open."'])
})

test('a greeting in two pieces, the second one slow', async () => {
  const peer = await Peer.open()
  const greeting = peer.driver.startSession()
  await rest()
  await peer.tells(...unit(1, 1, 'Hello.'))
  await peer.tells(start(2, 1))
  await advance(peer.clock, 600)
  await peer.tells(chunk(2, 'I am here.'), end(2))
  await advance(peer.clock, 250)
  expect(await greeting).toMatchObject({ completed: true, text: 'Hello. I am here.' })
})

test('speech that begins in the pause and never ends has until the time limit of the turn', async () => {
  const peer = await Peer.open()
  const turn = peer.driver.userSays('hi')
  await rest()
  await peer.tells(...unit(1, 2, 'a'))
  await peer.tells(start(2, 2))
  expect(await peer.play(turn)).toMatchObject({ completed: false })
  expect(peer.clock.now()).toBe(5_000 + 250)
})

test('what arrived while the process was busy counts, although the timer is first', async () => {
  const quiet = await Peer.open()
  const turn = watch(quiet.driver.userSays('hi'))
  await rest()
  await quiet.tells(...unit(1, 2, 'a'))
  quiet.clock.fireBy(250)
  await quiet.tells(new TurnStepFrame({ turnId: 2n, kind: 'model', name: 'm' }))
  expect(turn.state).toBe('pending')
  // The same at the end of a wait, and of the fixed time before an interruption.
  const late = await Peer.open()
  const ready = late.driver.until(() => late.driver.log.length > 0, 100)
  late.clock.fireBy(100)
  late.says(start(1, 1))
  expect(await ready).toBe(true)
  const cut = await Peer.open()
  void cut.driver.bargeIn('go', { waitForSpeech: false })
  await rest()
  cut.clock.fireBy(150)
  await cut.tells(start(1, 2))
  await advance(cut.clock, 250)
  expect(cut.sent.at(-1)).toBe('Finalize 1 ""')
})

test('ids up to 2^64 - 1 stay apart and go back as they came', async () => {
  const peer = await Peer.open()
  const [a, b] = [2n ** 64n - 2n, 2n ** 64n - 1n]
  peer.answer = (f) => (f.frame !== 'UserMessageFrame' ? [] : [a, b].flatMap((speechId) => [
    new SpeechStartFrame({ speechId, turnId: 2n }), new SpeechChunkFrame({ speechId, text: `${speechId % 10n}` }), new SpeechEndFrame({ speechId }),
  ]))
  const turn = await peer.play(peer.driver.userSays('hi'))
  expect(turn).toMatchObject({ completed: true, text: '4 5' })
  expect(peer.sent.slice(1)).toEqual([`Finalize ${a} "4"`, `Finalize ${b} "5"`])
  expect(() => checkSpeechIdsMonotonic(turn)).not.toThrow()
  await peer.tells(new SpeechStartFrame({ speechId: a - 1n, turnId: 2n }), new SpeechCancelFrame({ speechId: a - 1n }), new SpeechCancelFrame({ speechId: 2n ** 63n + 1n }))
  expect(peer.sent.slice(3)).toEqual([
    `Finalize ${a - 1n} ""`, 'Error "protocol" "SpeechCancel names speech 9223372036854775809, which this session never opened" false',
  ])
})

test('a brain that is never quiet ends at the time limit', async () => {
  const peer = await Peer.open()
  const turn = watch(peer.driver.userSays('hi', { timeoutMs: 1_000 }))
  await rest()
  await peer.tells(...unit(1, 2, 'a'))
  for (let i = 0; i < 9; i++) {
    await advance(peer.clock, 100)
    expect(turn.state).toBe('pending')
    await peer.tells(new ErrorFrame({ code: ErrorCode.INTERNAL, message: 'x', fatal: false }))
  }
  await advance(peer.clock, 249)
  await peer.tells(new ErrorFrame({ code: ErrorCode.INTERNAL, message: 'x', fatal: false }))
  expect(turn.state).toBe('resolved')
  expect(peer.driver.errors).toHaveLength(10)
})

test.each([NaN, 0, -1])('a time limit of %s is over at once', async (timeoutMs) => {
  const peer = await Peer.open()
  expect(await peer.play(peer.driver.until(() => false, timeoutMs))).toBe(false)
  expect(peer.clock.now()).toBe(0)
})

test('a time limit that no timer of Node can take does not end at once', async () => {
  const peer = await Peer.open()
  const wait = watch(peer.driver.waitClosed({ timeoutMs: Infinity }))
  await advance(peer.clock, 2 ** 31)
  expect(wait.state).toBe('pending')
  peer.hangUp(1000)
  await rest()
  expect(wait.state).toBe('resolved')
  // Whoever waits for something else is not kept either.
  const before = peer.clock.now()
  expect(await peer.play(peer.driver.until(() => false, 1_000))).toBe(false)
  expect(peer.clock.now()).toBe(before)
})

// ─── Interruptions ───────────────────────────────────────────────────────────

/** A brain that says two words at once and never ends by itself. */
async function talking(): Promise<Peer> {
  const peer = await Peer.open()
  peer.answer = (f) => {
    if (f.frame === 'UserMessageFrame') return [start(1, 2), chunk(1, 'a '), chunk(1, 'b ')]
    return f.frame === 'InterruptionFrame' ? [end(1)] : []
  }
  return peer
}

test('it talks over an answer 150 ms after the last words, and tells what was heard when the brain is quiet', async () => {
  const peer = await talking()
  const turn = await peer.play(peer.driver.bargeIn('go'))
  expect(turn).toMatchObject({ turnId: 2, interrupted: true, completed: true, heard: 'a b ' })
  expect(peer.sent).toEqual(['UserMessage 2 "go" ""', 'Interruption 2', 'Finalize 1 "a b "'])
  expect(peer.clock.now()).toBe(150 + 250)
})

test('it interrupts as often as it is told, and says what it is told to have heard', async () => {
  const peer = await talking()
  const turn = await peer.play(peer.driver.bargeIn('go', { interrupts: 3, heardPrefix: 'a' }))
  expect(turn.heard).toBe('a')
  expect(peer.sent.slice(1)).toEqual(['Interruption 2', 'Interruption 2', 'Interruption 2', 'Finalize 1 "a"'])
  const none = await talking()
  expect((await none.play(none.driver.bargeIn('go', { interrupts: 0, heardPrefix: '' }))).heard).toBe('')
  expect(none.sent.slice(1)).toEqual(['Interruption 2', 'Finalize 1 ""'])
})

test('a brain that goes on and on is interrupted after twice the pause at the latest', async () => {
  const peer = await talking()
  void peer.driver.bargeIn('go')
  await rest()
  for (let at = 100; at < 300; at += 100) {
    await advance(peer.clock, 100)
    await peer.tells(chunk(1, 'c '))
  }
  await advance(peer.clock, 99)
  expect(peer.sent).toHaveLength(1)
  // The limit is over, and the next words are the last that it waits for.
  await advance(peer.clock, 1)
  await peer.tells(chunk(1, 'c '))
  expect(peer.sent[1]).toBe('Interruption 2')
})

test('it can interrupt before any sound, whatever the brain does', async () => {
  const peer = await Peer.open()
  const turn = await peer.play(peer.driver.bargeIn('go', { waitForSpeech: false, speakDelayMs: 70 }))
  expect(turn).toMatchObject({ heard: null, units: [], completed: false, interrupted: true })
  expect(peer.sent).toEqual(['UserMessage 2 "go" ""', 'Interruption 2'])
  expect(peer.clock.now()).toBe(70 + 250)
})

test('it can wait for the whole answer, and cuts the speech that is open, or else the last', async () => {
  const peer = await Peer.open()
  const turn = watch(peer.driver.bargeIn('go', { waitForComplete: true, speakDelayMs: 0 }))
  await rest()
  await peer.tells(start(1, 2), chunk(1, 'a'))
  await advance(peer.clock, 4_000)
  expect(peer.sent).toHaveLength(1)
  await peer.tells(end(1), ...unit(2, 2, 'b'))
  await advance(peer.clock, 49)
  expect(peer.sent).toHaveLength(1)
  await advance(peer.clock, 1)
  expect(peer.sent[1]).toBe('Interruption 2')
  await advance(peer.clock, 250)
  expect(turn.state).toBe('resolved')
  expect(peer.sent[2]).toBe('Finalize 2 "b"')

  const open = await Peer.open()
  open.answer = (f) => (f.frame === 'UserMessageFrame' ? [start(1, 2), chunk(1, 'open'), ...unit(2, 2, 'b')] : [])
  expect((await open.play(open.driver.bargeIn('go'))).heard).toBe('open')
})

// ─── Speech that the brain takes back ────────────────────────────────────────

test('speech that is taken back is told once, with what was heard of it, and hears nothing more', async () => {
  const peer = await Peer.open()
  peer.driver.heardOnCancel = (unit) => unit.texts[0] ?? ''
  await peer.tells(start(1, 1), chunk(1, 'a'), chunk(1, 'b'), cancel(1), chunk(1, 'late'), end(1), cancel(1))
  expect(peer.sent).toEqual(['Finalize 1 "a"'])
  expect(peer.driver.turns.get(1)!.unit(1)).toMatchObject({ cancelled: true, ended: true, text: 'ab' })
  expect(peer.driver.cancels).toHaveLength(2)
})

test('what was said before it is over, and what came after it was not heard', async () => {
  const peer = await Peer.open()
  peer.driver.heardOnCancel = (unit) => `heard ${unit.text}`
  await peer.tells(...unit(1, 1, 'a'), start(2, 1), chunk(2, 'b'), start(3, 1), chunk(3, 'c'), ...unit(4, 1, 'd'), start(5, 1), cancel(3))
  // 2 is still open: it waits for its end.
  expect(peer.sent).toEqual(['Finalize 1 "heard a"', 'Finalize 3 "heard c"', 'Finalize 4 ""', 'Finalize 5 ""'])
  expect(peer.driver.turns.get(1)!.units.map((unit) => unit.cancelled)).toEqual([false, false, true, true, true])
  expect(peer.driver.turns.get(1)!.units.map((unit) => unit.ended)).toEqual([true, false, true, true, true])
})

test('a cancel after the end and the Finalize does nothing, and one of unknown speech is an error', async () => {
  const peer = await Peer.open()
  speaking(peer)
  await peer.play(peer.driver.startSession())
  peer.news()
  await peer.tells(cancel(1), cancel(9))
  expect(peer.news()).toEqual(['Error "protocol" "SpeechCancel names speech 9, which this session never opened" false'])
})

test('a Voqalize that cannot cancel skips it', async () => {
  const peer = await Peer.open()
  peer.driver.capabilities.delete(Capability.SPEECH_CANCEL)
  await peer.tells(start(1, 1), cancel(1), chunk(1, 'on'))
  expect(peer.sent).toEqual([])
  expect(peer.driver.turns.get(1)!.units[0]).toMatchObject({ cancelled: false, text: 'on' })
  expect(peer.driver.cancels).toHaveLength(1)
})

// ─── Requests and messages ───────────────────────────────────────────────────

test('it answers a request, refuses one with a reason and a kind, or leaves it', async () => {
  const peer = await Peer.open()
  const ask = async (requestId: bigint): Promise<string[]> => {
    await peer.tells(new ConfigureFrame({ requestId, config: {} }))
    return peer.news()
  }
  peer.driver.rejectCodes.set('configure', ErrorCode.UNSUPPORTED_VOICE)
  expect(await ask(1n)).toEqual(['Response 1 true "" null'])
  peer.driver.reject.set('configure', 'no such voice')
  expect(await ask(2n)).toEqual(['Response 2 false "no such voice" "unsupported_voice"'])
  peer.driver.rejectCodes.clear()
  expect(await ask(3n)).toEqual(['Response 3 false "no such voice" null'])
  peer.driver.withhold.add('configure')
  expect(await ask(4n)).toEqual([])
  expect(peer.driver.requests.map(({ requestId }) => requestId)).toEqual([1n, 2n, 3n, 4n])
})

test('messages of the app, in the shapes that its client sends', async () => {
  const peer = await Peer.open()
  const { driver } = peer
  await driver.sendRtvi(RTVIType.SEND_TEXT, { text: 'x' }, { id: 'i' })
  await driver.sendRtvi(RTVIType.UI_SNAPSHOT)
  await driver.sendUiEvent('tap', { row: 1 })
  await driver.sendUiEvent('tap')
  await driver.sendClientMessage('open', { row: 1 })
  await driver.sendClientMessage('open')
  await driver.sendCancel('gone')
  await driver.sendCancel()
  expect(peer.sent).toEqual([
    'RTVI "send-text" {"text":"x"} "i" null', 'RTVI "ui-snapshot" null null null',
    'RTVI "ui-event" {"event":"tap","payload":{"row":1}} null null', 'RTVI "ui-event" {"event":"tap","payload":{}} null null',
    'RTVI "client-message" {"t":"open","d":{"row":1}} null null', 'RTVI "client-message" {"t":"open","d":{}} null null',
    'Cancel "gone"', 'Cancel null',
  ])
})

const command = (data: unknown, type: RTVIType = RTVIType.UI_COMMAND) => new RTVIFrame({ type, data })
const state = (payload: unknown) => command({ command: '__voqal.conformance.state', payload })

test('the actions of the brain: only objects, and only those', async () => {
  const peer = await Peer.open()
  peer.says(command({ command: 'a' }), command([1]), command('x'), command(null), command({ command: 'b' }, RTVIType.SERVER_MESSAGE))
  expect(await peer.play(peer.driver.collectUiCommands())).toEqual([{ command: 'a' }])
  expect(peer.driver.rtvi).toHaveLength(5)
  expect(await peer.play(peer.driver.collectUiCommands({ minCount: 2, timeoutMs: 30 }))).toHaveLength(1)
  expect(peer.clock.now()).toBe(30)
})

test('it asks for the state of the brain, and unlike Python takes no old answer when no new one comes', async () => {
  const peer = await Peer.open()
  peer.answer = () => [state({ n: 1 }), command({ command: 'other' })]
  expect(await peer.play(peer.driver.dumpConversation())).toEqual({ n: 1 })
  peer.answer = () => [state({ n: 2 })]
  expect(await peer.play(peer.driver.dumpConversation())).toEqual({ n: 2 })
  peer.answer = () => [state(null)]
  expect(await peer.play(peer.driver.dumpConversation())).toEqual({})
  peer.news()
  peer.answer = () => []
  const before = peer.clock.now()
  await expect(peer.play(peer.driver.dumpConversation({ timeoutMs: 10 }))).rejects.toMatchObject({
    name: 'TimeoutError', message: 'brain did not echo __voqal.conformance.state',
  })
  expect(peer.clock.now() - before).toBe(10)
  expect(peer.news()).toEqual(['RTVI "client-message" {"t":"__voqal.conformance.dump","d":{}} null null'])
})

test('a late answer to an earlier question is not taken for the answer to the next one', async () => {
  const peer = await Peer.open()
  const ask = (timeoutMs = 10) => peer.play(peer.driver.dumpConversation({ timeoutMs }))
  await expect(ask()).rejects.toThrow('did not echo')
  peer.answer = () => [state({ n: 1 })]
  await expect(ask()).rejects.toThrow('did not echo')
  peer.answer = () => [state({ n: 2 }), state({ n: 3 })]
  expect(await ask()).toEqual({ n: 3 })
  // One that comes between two questions settles the first.
  peer.answer = () => []
  await expect(ask()).rejects.toThrow('did not echo')
  await peer.tells(state({ n: 4 }))
  peer.answer = () => [state({ n: 5 })]
  expect(await ask()).toEqual({ n: 5 })
  // An answer that nobody waits for is not kept for the next question.
  await peer.tells(state({ n: 6 }))
  peer.answer = () => []
  await expect(ask()).rejects.toThrow('did not echo')
})

test('only a state answers a question, and one that nobody asked for is no answer in advance', async () => {
  const peer = await Peer.open()
  const ask = () => peer.play(peer.driver.dumpConversation({ timeoutMs: 10 }))
  await peer.tells(state({ n: 1 }))
  peer.answer = () => [state({ n: 2 })]
  expect(await ask()).toEqual({ n: 2 })
  // Another action leaves the question open, so the next state is for this one.
  peer.answer = () => []
  await expect(ask()).rejects.toThrow('did not echo')
  await peer.tells(command({ command: 'other' }))
  peer.answer = () => [state({ n: 3 }), state({ n: 4 })]
  expect(await ask()).toEqual({ n: 4 })
})

// ─── The record ──────────────────────────────────────────────────────────────

test('it records when each message came, from the moment it was opened', async () => {
  const peer = new Peer()
  peer.clock.moveTo(1_000)
  await peer.driver.open()
  await advance(peer.clock, 5)
  await peer.tells(start(1, 1))
  await advance(peer.clock, 5)
  await peer.tells(chunk(1, 'a'))
  await advance(peer.clock, 5)
  await peer.tells(end(1), new InterruptionFrame({ throughTurn: 1n }), chunk(7, 'of nobody'), end(7))
  expect(peer.driver.log.map(({ frame, atMs }) => [frame.frame, atMs])).toEqual([
    ['SpeechStartFrame', 5], ['SpeechChunkFrame', 10], ['SpeechEndFrame', 15], ['InterruptionFrame', 15], ['SpeechChunkFrame', 15], ['SpeechEndFrame', 15],
  ])
  expect(peer.driver.turns.get(1)!.units).toMatchObject([{ startedMs: 5, textTimesMs: [10], endedMs: 15, texts: ['a'] }])
  expect([...peer.driver.turns.keys()]).toEqual([1])
})

test('what a turn holds goes on with the call', async () => {
  const peer = await Peer.open()
  peer.answer = (f) => (f.frame === 'UserMessageFrame' ? [start(1, 2), chunk(1, 'a')] : [])
  const turn: Turn = await peer.play(peer.driver.userSays('hi', { timeoutMs: 10 }))
  await peer.tells(chunk(1, 'b'), start(2, 2))
  expect(turn.text).toBe('ab')
  expect(turn.units).toHaveLength(1)
  expect(turn.completed).toBe(false)
})

// ─── The end ─────────────────────────────────────────────────────────────────

test('it ends the call, waits for the brain to hang up, and knows its code', async () => {
  const peer = await Peer.open()
  const over = watch(peer.driver.endSession())
  await rest()
  expect(peer.sent).toEqual(['End'])
  expect(over.state).toBe('pending')
  expect(peer.driver.closeCode).toBeNull()
  peer.hangUp(4000, 'no')
  await rest()
  expect(over.state).toBe('resolved')
  expect(peer.driver.closeCode).toBe(4000)
  expect(await peer.driver.waitClosed()).toBe(4000)
})

test.each([[1005, 1005], [1006, null]])('a connection that ends with %s has the code %s', async (code, seen) => {
  const peer = await Peer.open()
  peer.hangUp(code)
  expect(await peer.driver.waitClosed()).toBe(seen)
})

test('nobody waits for a brain that has hung up, and what it said last still counts', async () => {
  const peer = await Peer.open()
  const turn = peer.driver.userSays('hi')
  await rest()
  peer.says(...unit(1, 2, 'bye'))
  peer.hangUp(1011)
  await expect(peer.play(turn)).rejects.toThrow('received 1011 (internal error); then sent 1011 (internal error)')
  expect(peer.driver.turns.get(2)!.units[0]!.text).toBe('bye')
  expect(peer.clock.now()).toBe(0)
  await expect(peer.driver.userSays('there?')).rejects.toMatchObject({ name: 'ConnectionClosedError' })
})

test('the code is not told when this side hung up', async () => {
  const peer = await Peer.open()
  await peer.driver.close()
  expect(peer.driver.closeCode).toBeNull()
})

test('an answer that comes too late to be sent is no fault of the brain', async () => {
  const peer = await Peer.open()
  peer.says(new ConfigureFrame({ requestId: 1n, config: {} }))
  peer.hangUp(4000)
  expect(await peer.driver.waitClosed()).toBe(4000)
  await peer.driver.close()
})

// ─── Rubbish ─────────────────────────────────────────────────────────────────

const RUBBISH = Uint8Array.of(0xff)

test('rubbish ends the wait with what is wrong, once: close says nothing more', async () => {
  const peer = await Peer.open()
  peer.answer = () => [RUBBISH]
  await expect(peer.play(peer.driver.userSays('hi'))).rejects.toMatchObject({
    name: 'ConformanceError', message: expect.stringMatching(/^the brain sent something that is no message of the wire: Envelope parse failed/) as string,
  })
  expect(peer.clock.now()).toBe(0)
  await peer.driver.close()
})

test('close tells of rubbish that nothing has told of, and closes all the same', async () => {
  const peer = await Peer.open()
  await peer.tells(RUBBISH)
  await expect(peer.driver.close()).rejects.toMatchObject({ name: 'ConformanceError' })
  await expect(peer.driver.sendCancel()).rejects.toMatchObject({ name: 'ConnectionClosedOK' })
})

test('a context closes every call, also when the first one has something to tell', async () => {
  const under: BrainUnderTest = { tap: (line) => ({ opened: () => line.toKit(RUBBISH) }) }
  const { driver, context, play } = await driverOf(under)
  const second = await play(context.connect())
  await expect(context.close()).rejects.toThrow('no message of the wire')
  await expect(driver.sendCancel()).rejects.toMatchObject({ name: 'ConnectionClosedOK' })
  await expect(second.sendCancel()).rejects.toMatchObject({ name: 'ConnectionClosedOK' })
  await context.close()
})

test('close reads what has arrived before it ends, so that rubbish at the last moment is told', async () => {
  const peer = await Peer.open()
  peer.says(...unit(1, 1, 'a', 'b', 'c', 'd'), RUBBISH)
  await expect(peer.driver.close()).rejects.toMatchObject({ name: 'ConformanceError' })
  expect(peer.driver.log).toHaveLength(6)
})

test('what came before rubbish and after it is recorded, and the end is seen', async () => {
  const peer = await Peer.open()
  peer.says(start(1, 1), RUBBISH, chunk(1, 'a'))
  peer.hangUp(4000)
  await rest()
  expect(peer.driver.log).toHaveLength(2)
  expect(peer.driver.closeCode).toBe(4000)
})

test('an empty message is skipped, and does not count as one', async () => {
  const peer = await Peer.open()
  const turn = watch(peer.driver.userSays('hi', { timeoutMs: 100 }))
  await rest()
  await advance(peer.clock, 190)
  await peer.tells(new Uint8Array())
  await advance(peer.clock, 160)
  expect(turn.state).toBe('resolved')
  expect(peer.driver.log).toEqual([])
  await peer.tells(start(1, 2))
  expect(peer.driver.log).toHaveLength(1)
})
