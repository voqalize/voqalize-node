/** The rules of the adapter that Python's tests do not name: order, cuts, what counts as said, the end. */
import { create, toBinary } from '@bufbuild/protobuf'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { BrainAdapter } from '../../src/internal/brain-adapter.ts'
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type Finalize, type Session, type Turn, type UserMessage } from '../../src/index.ts'
import { CLOSE_TIMEOUT_MS, STUCK_TURN_MS } from '../../src/internal/brain-adapter.ts'
import { currentCall } from '../../src/internal/context.ts'
import {
  CancelFrame, EndFrame, ErrorFrame, FinalizeFrame, InterruptionFrame, ResponseFrame, RTVIFrame, UserIdleFrame, UserMessageFrame, WIRE_VERSION, type Frame,
} from '../../src/wire/frames.ts'
import { EnvelopeSchema } from '../../src/wire/gen/voqalize/frames/frames_pb.ts'
import { WireSerializer } from '../../src/wire/serializer.ts'
import { ErrorCode, RTVIType } from '../../src/wire/vocabulary.ts'
import { names, ofKind, openAdapter, openCall, rest, startFrame, started, textOf } from '../support/adapter.ts'
import { captureLogs } from '../support/session.ts'

let logs: ReturnType<typeof captureLogs>
let strays: unknown[]
const stray = (error: unknown): void => void strays.push(error)
beforeEach(() => {
  logs = captureLogs()
  strays = []
  process.on('unhandledRejection', stray)
})
afterEach(async () => {
  await rest()
  logs.stop()
  process.off('unhandledRejection', stray)
  expect(strays).toEqual([])
})
const logged = (level = 'ERROR') => logs.lines.filter((l) => l.level === level).map((l) => l.message)

const message = (turnId: number, text = '') => new UserMessageFrame({ turnId: BigInt(turnId), text })
const interruption = (throughTurn: number) => new InterruptionFrame({ throughTurn: BigInt(throughTurn) })
const finalize = (speechId: number, heardText = '') => new FinalizeFrame({ speechId: BigInt(speechId), heardText })
const rtvi = (id: string) => new RTVIFrame({ type: RTVIType.CLIENT_MESSAGE, id })
const never = new Promise<never>(() => {})

type Speak = (msg: UserMessage, turn: Turn, session: Session) => unknown

/** A brain whose turns are `speak`, and which keeps what it was told. */
class Scripted extends Brain {
  seen: string[] = []
  finals: Finalize[] = []
  speak: Speak
  constructor(speak: Speak = () => {}) {
    super()
    this.speak = speak
  }
  override onUserMessage(session: Session, msg: UserMessage, turn: Turn) {
    this.seen.push(`message ${msg.text}`)
    return this.speak(msg, turn, session) as void
  }
  override onUserIdle(): void {
    this.seen.push('idle')
  }
  override onRtvi(_session: Session, msg: { id: string | null }): Promise<void> | void {
    this.seen.push(`rtvi ${msg.id}`)
  }
  override onFinalize(_session: Session, fin: Finalize): Promise<void> | void {
    this.finals.push(fin)
  }
  override onSessionEnd(_session: Session): Promise<void> | void {
    this.seen.push('session end')
  }
}

async function call(brain: Brain, options: Parameters<typeof openCall>[1] = {}) {
  const open = openCall(brain, options)
  await open.receive(startFrame())
  return open
}

const generator = (...speech: unknown[]) => (async function* () { yield* speech })()
const line = (...texts: string[]) => [new SpeechStart(), ...texts.map((t) => new SpeechChunk(t)), new SpeechEnd()]

describe('what starts, and when', () => {
  test('a message and an EndFrame that arrive together: the brain is never asked', async () => {
    const brain = new Scripted()
    const { receive } = await call(brain)
    await receive(message(2, 'a'), rtvi('r'), new EndFrame())
    expect(brain.seen).toEqual(['session end'])
  })

  test('nor when the interruption is right behind it', async () => {
    const brain = new Scripted()
    const { receive } = await call(brain)
    await receive(message(2, 'a'), interruption(2))
    expect(brain.seen).toEqual([])
  })

  test('turns and app messages start in the order they arrived', async () => {
    const brain = new Scripted()
    const { receive } = await call(brain)
    await receive(message(2, 'a'), rtvi('r'), new UserIdleFrame({ turnId: 3n }), message(4, 'b'))
    expect(brain.seen).toEqual(['message a', 'rtvi r', 'idle', 'message b'])
  })

  test('also while the feeder waits in onFinalize', async () => {
    const gate = Promise.withResolvers<void>()
    const brain = new Scripted()
    brain.onFinalize = () => gate.promise
    const { receive } = await call(brain)
    await receive(message(2, 'a'), finalize(9), message(3, 'b'))
    expect(brain.seen).toEqual(['message a'])
    gate.resolve()
    await rest()
    expect(brain.seen).toEqual(['message a', 'message b'])
  })

  test('app messages overlap', async () => {
    const brain = new Scripted()
    const told = brain.onRtvi.bind(brain)
    brain.onRtvi = async (...args) => {
      await told(...args)
      await never
    }
    const { receive } = await call(brain)
    await receive(rtvi('1'), rtvi('2'))
    expect(brain.seen).toEqual(['rtvi 1', 'rtvi 2'])
  })

  test('one that cannot start leaves the others alone', async () => {
    const brain = new Scripted()
    const { receive } = await call(brain)
    brain.onUserMessage = undefined as never // a JavaScript brain without the callback
    await receive(message(2), rtvi('r'))
    expect(brain.seen).toEqual(['rtvi r'])
    expect(logged()).toEqual(['brain: turn 2 failed'])
  })
})

// The bench case session_start_fields shows the rounded number; its brain cannot log initJson.
test('init is rounded beyond 2^53, and initJson has every digit that Voqalize sent', async () => {
  const init = '{"z": 1, "a": {"big": 12345678901234567890, "s": "x"}}'
  const sessionStart = { sessionId: 's', turnId: 1n, init, wireVersion: WIRE_VERSION }
  const bytes = toBinary(EnvelopeSchema, create(EnvelopeSchema, { body: { case: 'sessionStart', value: sessionStart } }))
  const brain = new Scripted()
  await openCall(brain).receive(new WireSerializer().deserialize(bytes))
  expect(brain.session.init).toEqual({ z: 1, a: { big: 12345678901234567000, s: 'x' } })
  expect(brain.session.initJson).toBe(init)
})

describe('the greeting', () => {
  class Greeter extends Scripted {
    override greet() {
      return 'Hello'
    }
  }

  test('leaves as one burst', async () => {
    const { frames, receive } = openCall(new Greeter(() => generator(...line('answer'))))
    await receive(startFrame(), message(2))
    expect(names(frames).slice(0, 3)).toEqual(['SpeechStartFrame', 'SpeechChunkFrame', 'SpeechEndFrame'])
    expect(textOf(frames)).toBe('Helloanswer')
  })

  test('is not said when an interruption came first', async () => {
    const { frames, receive } = openCall(new Greeter())
    await receive(startFrame(), interruption(1))
    expect(frames).toEqual([])
  })

  test('must be text', async () => {
    const brain = new Greeter()
    brain.greet = (() => generator()) as never
    const { frames } = await call(brain)
    expect(frames[0]).toMatchObject({ frame: 'ErrorFrame', message: expect.stringMatching(/^greet failed: greet must not be a generator/) })
  })

  // Each as Python 0.18.0 does it, where `[]` and `{}` count as empty.
  test.each<[unknown, boolean]>([
    ['', false], [null, false], [undefined, false], [0, false], [[], false], [{}, false],
    [5, true], [true, true], [['a'], true], [{ a: 1 }, true], [new Date(0), true],
  ])('that is %j, and the call goes on', async (greeting, odd) => {
    const brain = new Greeter(() => generator(...line('hello')))
    brain.greet = () => greeting as string
    const { frames, receive } = await call(brain)
    expect(names(frames)).toEqual(odd ? ['SpeechStartFrame', 'SpeechEndFrame'] : [])
    expect(logs.lines.map((l) => [l.level, l.message, (l.error as Error).name])).toEqual(
      odd ? [['ERROR', 'brain: the greeting is not text, and was not spoken', 'TypeError']] : [])
    await receive(message(2))
    expect(textOf(frames)).toBe('hello')
  })

  test('an onSessionStart that fails because the call ended is no news', async () => {
    const brain = new Greeter()
    const gate = Promise.withResolvers<void>()
    brain.onSessionStart = () => gate.promise
    const { runner, frames } = await call(brain)
    const over = runner.cancel()
    gate.reject(new Error('the request was closed'))
    await over
    expect([frames, logged(), logged('DEBUG')]).toEqual([[], [], ['brain: on_session_start ended with the session']])
  })

  test('is not asked for when the call ended during onSessionStart', async () => {
    const brain = new Greeter()
    const gate = Promise.withResolvers<void>()
    brain.onSessionStart = () => gate.promise
    brain.greet = () => {
      brain.seen.push('greet')
      return ''
    }
    const { runner, frames } = await call(brain)
    const over = runner.cancel()
    gate.resolve()
    await over
    expect([brain.seen, frames]).toEqual([['session end'], []])
  })
})

describe('what counts as generated', () => {
  test('an emoji split over two chunks is whole, and a half that is left comes out at the end', async () => {
    const brain = new Scripted(() => generator(...line('a\ud83d', '\ude42b\ud83d')))
    const { frames, receive } = await call(brain)
    await receive(message(2))
    expect(ofKind(frames, 'SpeechChunkFrame').map((f) => f.text)).toEqual(['a', '🙂b', '\ufffd'])
    expect(names(frames).at(-1)).toBe('SpeechEndFrame')
    await receive(finalize(1, 'a🙂b\ufffd'))
    expect(brain.finals[0]).toMatchObject({ generated: 'a🙂b\ufffd', interrupted: false })
  })

  test('the half also comes out when the SDK ends the speech, but not after a cut', async () => {
    const brain = new Scripted((msg, { race }) => (async function* () {
      yield new SpeechStart()
      yield new SpeechChunk('a\ud83d')
      if (msg.text === 'wait') await race(never)
    })())
    const { frames, receive } = await call(brain)
    await receive(message(2))
    expect(ofKind(frames, 'SpeechChunkFrame').map((f) => f.text)).toEqual(['a', '\ufffd'])
    frames.length = 0
    await receive(message(3, 'wait'))
    await receive(interruption(3))
    expect(names(frames)).toEqual(['SpeechStartFrame', 'SpeechChunkFrame'])
  })

  test('not a chunk that the full queue dropped (issue 307)', async () => {
    const brain = new Scripted(() => generator(...line('one ', 'two ', 'three')))
    const open = await call(brain, { bulkMax: 3 })
    open.reading = false
    await open.receive(message(2))
    open.read()
    expect(textOf(open.frames)).toBe('one two ')
    await open.receive(finalize(1, 'one two '))
    expect(brain.finals[0]).toMatchObject({ generated: 'one two ', interrupted: false })
  })

  test('but a chunk that an interruption took back does, of every turn up to it and of no other', async () => {
    const brain = new Scripted((msg) => generator(...line(msg.text)))
    brain.greet = () => 'greeting '
    const open = openCall(brain)
    open.reading = false
    await open.receive(startFrame(), message(2, 'two '), message(3, 'three '), message(4, 'four '))
    await open.receive(interruption(3))
    open.read()
    expect(textOf(open.frames)).toBe('four ')
    expect([ofKind(open.frames, 'SpeechStartFrame').length, ofKind(open.frames, 'SpeechEndFrame').length]).toEqual([4, 4])
    const turnOf = new Map(ofKind(open.frames, 'SpeechStartFrame').map((f) => [Number(f.turnId), Number(f.speechId)]))
    await open.receive(finalize(turnOf.get(2)!), finalize(turnOf.get(4)!, 'four '))
    expect(brain.finals).toMatchObject([
      { heard: '', generated: 'two ', interrupted: true }, { generated: 'four ', interrupted: false },
    ])
  })
})

describe('speech in the wrong place', () => {
  const cases: [string, unknown[], string[], string][] = [
    ['a chunk before a start', [new SpeechChunk('x')], [], 'SpeechChunk outside a speech unit'],
    ['an end before a start', [new SpeechEnd()], [], 'SpeechEnd with no open speech unit'],
    ['a start inside speech', [new SpeechStart(), new SpeechStart()], ['SpeechStartFrame', 'SpeechEndFrame'], 'SpeechStart inside an open speech unit'],
    ['text', ['hello'], [], 'a brain may not yield a string'],
    ['another object', [new Date(0)], [], 'a brain may not yield a Date'],
    ['nothing', [undefined], [], 'a brain may not yield undefined'],
    ['a chunk of a number', [new SpeechStart(), new SpeechChunk(5 as never)], ['SpeechStartFrame', 'SpeechEndFrame'], 'the text of a SpeechChunk must be a string, not a number'],
  ]
  test.each(cases)('%s ends the turn', async (_name, speech, expected, why) => {
    const { frames, receive } = await call(new Scripted(() => generator(...speech)))
    await receive(message(2))
    expect(names(frames)).toEqual(expected)
    expect(logs.lines).toMatchObject([{ level: 'ERROR', message: 'brain: turn 2 failed', error: { message: why } }])
  })

  test('a chunk without text says nothing', async () => {
    const { frames, receive } = await call(new Scripted(() => generator(...line(undefined as never, null as never, ''))))
    await receive(message(2))
    expect(names(frames)).toEqual(['SpeechStartFrame', 'SpeechEndFrame'])
  })

  test('the speech is closed before what the cleanup sends', async () => {
    const { frames, receive } = await call(new Scripted((_msg, _turn, session) => (async function* () {
      try {
        yield new SpeechStart()
        yield 'wrong'
      } finally {
        session.end()
      }
    })()))
    await receive(message(2))
    expect(names(frames)).toEqual(['SpeechStartFrame', 'SpeechEndFrame', 'EndFrame'])
  })

  test('speech of another copy of the package is speech', async () => {
    const { frames, receive } = await call(new Scripted(() =>
      generator({ type: 'speechStart', speechId: null }, { type: 'speechChunk', text: 'hi' }, { type: 'speechEnd' })))
    await receive(message(2))
    expect(textOf(frames)).toBe('hi')
  })
})

describe('what waits when the session closes', () => {
  // Python drops the first of them without a word, and delivers the later ones for a moment.
  test.each([['End', () => new EndFrame()], ['Cancel', () => new CancelFrame()]])('is told without its content, an app message at WARNING: %s', async (_, last) => {
    const brain = new Scripted()
    const { receive } = await call(brain)
    const event = new RTVIFrame({ type: RTVIType.UI_EVENT, data: { event: 'PRIVATE', payload: 'PRIVATE' }, id: 'PRIVATE' })
    await receive(message(2, 'PRIVATE'), event, last())
    expect(brain.seen).toEqual(['session end'])
    const lines = logs.lines.filter((l) => /the session closes|the call is ending/.test(l.message))
    expect(lines.map((l) => [l.level, l.message, l.call?.sessionId])).toEqual([
      // A Cancel overtakes them in the queue, an End comes behind.
      ['DEBUG', _ === 'End' ? 'brain: turn 2 was not started: the session closes' : 'session: a UserMessageFrame was not handled: the session closes', 's'],
      ['WARNING', "session: an app message of type 'ui-event' was dropped: the call is ending", 's'],
    ])
    expect(JSON.stringify(logs.lines)).not.toContain('PRIVATE')
  })

  test('an app message that comes while the session closes is told too, once', async () => {
    const brain = new Scripted()
    const gate = Promise.withResolvers<void>()
    brain.onSessionEnd = () => gate.promise
    const { receive } = await call(brain)
    await receive(new EndFrame())
    await receive(rtvi('late'), message(2))
    gate.resolve()
    await rest()
    expect(brain.seen).toEqual([])
    expect(logged('WARNING')).toEqual(["session: an app message of type 'client-message' was dropped: the call is ending"])
  })
})

describe('turns that start together', () => {
  test('the first says all it can without waiting before the next begins, app messages too', async () => {
    const brain = new Scripted((msg) => (async function* () { yield* line(`${msg.text}1`, `${msg.text}2`); yield* line(`${msg.text}3`) })())
    const gate = Promise.withResolvers<void>()
    brain.greet = async () => { await gate.promise; return 'hello ' }
    const { receive, frames } = await call(brain)
    await receive(message(2, 'a'), rtvi('r'), message(3, 'b'))
    gate.resolve()
    await rest()
    expect(textOf(frames)).toBe('hello a1a2a3b1b2b3')
    expect(ofKind(frames, 'SpeechStartFrame').map((f) => [f.speechId, f.turnId])).toEqual([[1n, 1n], [2n, 2n], [3n, 2n], [4n, 3n], [5n, 3n]])
    expect(brain.seen).toEqual(['message a', 'rtvi r', 'message b'])
  })
})

describe('which speech an interruption can still take back', () => {
  test('a finalized one is forgotten once a later one is finalized', async () => {
    const { adapter, takenBack } = await started(new Scripted(() => generator(...line('a'))))
    for (let turn = 2; turn <= 50; turn++) {
      await adapter.handleFrame(message(turn))
      await rest()
      await adapter.handleFrame(finalize(turn - 1, 'a'))
    }
    await adapter.handleFrame(message(51))
    await rest()
    await adapter.handleFrame(interruption(51))
    // The last one finalized, and the one that is spoken now.
    expect(takenBack).toEqual([new Set([49n, 50n])])
  })

  test('a Finalize that comes late forgets no later speech, and an interruption names each only once', async () => {
    const { adapter, takenBack } = await started(new Scripted(() => generator(...line('a'))))
    const speak = async (turn: number) => {
      await adapter.handleFrame(message(turn))
      await rest()
    }
    await speak(2)
    await speak(3)
    await adapter.handleFrame(finalize(2))
    await adapter.handleFrame(finalize(1))
    await adapter.handleFrame(interruption(3))
    await speak(4)
    await adapter.handleFrame(interruption(4))
    expect(takenBack).toEqual([new Set([1n, 2n]), new Set([3n])])
  })

  test('one whose Finalize overtook its text is still found', async () => {
    const brain = new Scripted(async function* (_msg, turn, session) {
      const start = new SpeechStart()
      yield start
      yield new SpeechChunk('waits in the queue')
      await turn.race(session.cancelSpeech(start.speechId))
    })
    const open = await call(brain)
    open.reading = false
    await open.receive(message(2))
    await open.receive(finalize(1))
    await open.receive(interruption(2))
    open.read()
    expect(textOf(open.frames)).toBe('')
  })
})

describe('a request of onSessionEnd, after an End', () => {
  const ending = async (ask: (session: Session) => Promise<unknown>, answer: Frame) => {
    const brain = new Scripted(() => generator(...line('a')))
    let outcome = 'waits'
    brain.onSessionEnd = (session) => ask(session).then(() => void (outcome = 'answered'), (e: Error) => void (outcome = e.name))
    const open = await call(brain)
    await open.receive(message(2))
    await open.receive(new EndFrame())
    await open.receive(answer)
    return { ...open, outcome: () => outcome }
  }

  test('gets its answer at once', async () => {
    const { outcome, closed } = await ending(
      (s) => s.configure({ idle: { timeoutMs: 0 } }), new ResponseFrame({ requestId: 1n, accepted: true }))
    expect([outcome(), closed.length]).toEqual(['answered', 1])
  })

  test('does not get a Finalize: the feeder reads nothing after an End, in Python too', async () => {
    const { outcome, advance } = await ending((s) => s.cancelSpeech(1), finalize(1, 'a'))
    expect(outcome()).toBe('waits')
    await advance(10_000)
    expect(outcome()).toBe('TimeoutError')
  })

  test('an answer after all that is not looked at', async () => {
    const { runner } = await ending(async () => {}, finalize(1))
    logs.lines.length = 0
    runner.enqueueInbound(new ResponseFrame({ requestId: 9n, accepted: true }))
    expect(logs.lines).toEqual([])
  })
})

describe('a request when the connection is gone', () => {
  const asks = (session: Session) => [session.configure({}), session.cancelSpeech(1)]
  const fails = (waits: Promise<unknown>[]) => {
    const seen: string[] = []
    for (const wait of waits) wait.catch((e: Error) => void seen.push(`${e.name}: ${e.message}`))
    return seen
  }

  test('fails at once in onSessionEnd, and is not sent', async () => {
    const brain = new Scripted(() => generator(...line('a')))
    let seen: string[] = []
    brain.onSessionEnd = async (session) => {
      const waits = asks(session)
      seen = fails(waits)
      await Promise.allSettled(waits)
    }
    const { runner, receive, frames, clock } = await call(brain)
    await receive(message(2))
    runner.disconnected()
    await runner.cancel()
    expect(seen).toEqual(['configure', 'cancel_speech'].map((op) => `AbortError: ${op}: the connection of this call is closed, so no answer can come`))
    expect(names(frames)).toEqual(['SpeechStartFrame', 'SpeechChunkFrame', 'SpeechEndFrame'])
    expect(clock.nextDue()).toBeNull()
    expect(logged('WARNING')).toEqual([])
  })

  test('one that waits in onSessionEnd fails when the connection goes', async () => {
    const brain = new Scripted(() => generator(...line('a')))
    let seen: string[] = []
    brain.onSessionEnd = async (session) => {
      const waits = asks(session)
      seen = fails(waits)
      await Promise.allSettled(waits)
    }
    const { runner, receive, closed, clock } = await call(brain)
    await receive(message(2))
    await receive(new EndFrame())
    expect([seen, closed.length]).toEqual([[], 0])
    runner.disconnected()
    await rest()
    expect([seen, closed.length]).toEqual([Array(2).fill('AbortError: the session has ended'), 1])
    expect(clock.nextDue()).toBeNull()
  })

  test('a turn that waits hears of it once it is cut, not before', async () => {
    const seen: unknown[] = []
    const { runner, receive } = await call(new Scripted(async (_msg, turn, session) => {
      await session.configure({}).catch((e: Error) => seen.push(e.name, turn.signal.aborted))
    }))
    await receive(message(2))
    runner.disconnected()
    await rest()
    expect(seen).toEqual([])
    await runner.cancel()
    expect(seen).toEqual(['AbortError', true])
  })

  test('also when it went before the call had begun', async () => {
    const brain = new Scripted()
    let seen = ''
    brain.onSessionEnd = (session) => session.configure({}).catch((e: Error) => void (seen = e.name))
    const { runner, clock } = openCall(brain)
    runner.enqueueInbound(startFrame())
    runner.disconnected()
    await rest()
    await runner.cancel()
    expect([seen, clock.nextDue()]).toEqual(['AbortError', null])
  })

  test('a speech that is finalized already is still answered', async () => {
    const brain = new Scripted(() => generator(...line('a')))
    let heard = ''
    brain.onSessionEnd = async (session) => void (heard = (await session.cancelSpeech(1)).heard)
    const { runner, receive } = await call(brain)
    await receive(message(2))
    await receive(finalize(1, 'a'))
    runner.disconnected()
    await runner.cancel()
    expect(heard).toBe('a')
  })

  test('and after the call, on a session that somebody kept', async () => {
    const { runner, receive } = await call(new Scripted())
    const session = await new Promise<Session>((resolve) => {
      const brain = new Scripted()
      brain.onSessionStart = resolve
      void call(brain).then(async (open) => { await open.runner.cancel(); open.runner.release() })
    })
    await receive(new EndFrame())
    await runner.cancel()
    await rest()
    const waits = asks(session)
    const seen = fails([waits[0]!])
    await Promise.allSettled(waits)
    expect(seen).toEqual(['AbortError: configure: the connection of this call is closed, so no answer can come'])
  })
})

describe('what the brain is told', () => {
  test('an error of Voqalize', async () => {
    const brain = new Scripted()
    const seen: unknown[] = []
    brain.onError = async (_session, error) => void seen.push(error)
    const { receive } = await call(brain)
    await receive(new ErrorFrame({ code: 'overload', message: 'slow down', fatal: false }))
    expect(seen).toEqual([{ code: 'overload', message: 'slow down', fatal: false }])
  })

  test('a second Finalize, or one of speech that never was, has nothing generated', async () => {
    const brain = new Scripted(() => generator(...line('a')))
    const { receive } = await call(brain)
    await receive(message(2))
    await receive(finalize(1, 'a'), finalize(1), finalize(7))
    expect(brain.finals.map((f) => f.generated)).toEqual(['a', '', ''])
  })

  test('nothing after the closing began, whoever asks', async () => {
    const brain = new Scripted()
    const { adapter } = openAdapter(brain)
    await adapter.handleFrame(startFrame())
    await adapter.close()
    for (const frame of [message(2), rtvi('r'), finalize(1), startFrame()]) await adapter.handleFrame(frame)
    await rest()
    expect([brain.seen, brain.finals]).toEqual([['session end'], []])
  })

  test('the steps of a turn count from the arrival of its message, those of the greeting from the start', async () => {
    const brain = new Scripted((_msg, _turn, session) => (async function* () {
      await gate.promise
      session.reportStep({ kind: 'model', name: 'm', durationMs: 100 })
    })())
    const gate = Promise.withResolvers<void>()
    const open = openCall(brain)
    await open.advance(1000)
    await open.receive(startFrame())
    await open.advance(300)
    brain.session.reportStep({ kind: 'model', name: 'm', durationMs: 100 }, { turnId: 1 })
    await open.receive(message(2))
    await open.advance(500)
    gate.resolve()
    await rest()
    expect(ofKind(open.frames, 'TurnStepFrame').map((f) => [f.turnId, f.startMs])).toEqual([[1n, 200], [2n, 400]])
  })

  test('another version of the wire, in words', async () => {
    const open = openCall(new Scripted())
    await open.receive(startFrame({ wireVersion: WIRE_VERSION + 1 }))
    const why = `Voqalize speaks ${WIRE_VERSION + 1}, this SDK speaks ${WIRE_VERSION}`
    expect(open.frames).toMatchObject([{ message: `wire version mismatch: ${why}` }, { frame: 'EndFrame' }])
    expect(logged('INFO')).toEqual(['session s: ending (reason=wire_version_mismatch)'])
    expect(logged()).toEqual([`brain: refusing the session: ${why}`])
  })
})

describe('an error in the brain', () => {
  test('in the middle of speech closes it, and the next turn runs', async () => {
    const { frames, receive } = await call(new Scripted((msg) => (async function* () {
      yield new SpeechStart()
      yield new SpeechChunk(msg.text)
      if (msg.text === 'bad') throw new Error('crash')
    })()))
    await receive(message(2, 'bad'))
    await receive(message(3, 'good'))
    expect([names(frames).filter((n) => n === 'SpeechEndFrame').length, textOf(frames)]).toEqual([2, 'badgood'])
  })

  test('in onFinalize, thrown or rejected, does not stop the feeder', async () => {
    const brain = new Scripted()
    const { receive } = await call(brain)
    for (const fail of [() => { throw new Error('at once') }, async () => { throw new Error('later') }]) {
      brain.onFinalize = fail
      await receive(finalize(1), message(2, 'next'))
    }
    expect(brain.seen).toEqual(['message next', 'message next'])
    expect(logged()).toEqual(Array(2).fill('session: adapter.handleFrame failed for FinalizeFrame'))
  })

  test.each<[unknown, string]>([
    ['text', 'text'], [null, 'null'], [Object.create(null), 'unknown error'], [new Error('half \ud83d'), 'half \ufffd'],
  ])('that is not an Error is told all the same: %j', async (thrown, words) => {
    const brain = new Scripted()
    brain.onSessionStart = () => { throw thrown }
    const { frames } = await call(brain)
    expect(frames).toMatchObject([{ message: `on_session_start failed: ${words}` }, { frame: 'EndFrame' }])
    expect(logged()).toEqual(['brain: on_session_start failed'])
  })

  test.each<[unknown, string]>([
    [null, 'null'], [5, 'a number'], ['text', 'a string'], [true, 'a boolean'], [[], 'an array'], [[['a', 1]], 'an array'],
  ])('init %j is refused, in words', async (init, kind) => {
    await openCall(new Scripted()).receive(startFrame({ init: init as never }))
    const lines = logs.lines.filter((l) => l.level !== 'DEBUG')
    expect(lines).toMatchObject([{ level: 'ERROR', message: `session: the call is refused: a session's init must be a JSON object, not ${kind}` }])
  })

  test('another error at the start is no bad init: it is logged, and the call is left as it is', async () => {
    const open = openCall(new Scripted())
    vi.spyOn(BrainAdapter.prototype, 'handleFrame').mockRejectedValueOnce(new Error('a bug'))
    await open.receive(startFrame())
    expect([open.frames, open.closed.length]).toEqual([[], 0])
    expect(logged()).toEqual(['session: adapter.handleFrame failed for SessionStartFrame'])
    vi.restoreAllMocks()
  })

  test('an empty init is an empty object', async () => {
    const brain = new Scripted()
    await openCall(brain).receive(startFrame({ init: '' as never }))
    expect(brain.session.init).toEqual({})
  })

  test('an init that is no object: the call is closed at once, and nothing of the brain runs', async () => {
    const brain = new Scripted()
    const open = openCall(brain)
    await open.receive(startFrame({ init: [1] }), message(2), rtvi('r'), finalize(1), new ResponseFrame(), new EndFrame())
    expect([brain.seen, open.closed.length]).toEqual([[], 1])
    expect(open.frames).toEqual([
      new ErrorFrame({ code: ErrorCode.PROTOCOL, message: "a session's init must be a JSON object, not an array", fatal: true }),
      new EndFrame(),
    ])
    expect(logged()).toEqual(["session: the call is refused: a session's init must be a JSON object, not an array"])
  })
})

describe('a turn that was cut', () => {
  const deaf = (gate: Promise<void>): Speak => (msg, _turn, session) => (async function* () {
    yield new SpeechStart()
    if (msg.text !== 'deaf') return
    await gate
    session.sendRtvi(RTVIType.SERVER_MESSAGE, 'late')
    yield new SpeechChunk('never')
  })()

  test('is not waited for; what it does later goes through, but not its speech', async () => {
    const gate = Promise.withResolvers<void>()
    const { frames, receive } = await call(new Scripted(deaf(gate.promise)))
    await receive(message(2, 'deaf'))
    await receive(interruption(2), message(3))
    expect(ofKind(frames, 'SpeechStartFrame').map((f) => f.turnId)).toEqual([2n, 3n])
    gate.resolve()
    await rest()
    expect(frames.at(-1)).toMatchObject({ frame: 'RTVIFrame', data: 'late', turnId: 2n })
    expect(textOf(frames)).toBe('')
  })

  test('is named once when it still runs after two seconds', async () => {
    const gate = Promise.withResolvers<void>()
    const { receive, advance } = await call(new Scripted(deaf(gate.promise)))
    await receive(message(2, 'deaf'))
    await receive(interruption(2))
    await advance(STUCK_TURN_MS - 1)
    expect(logged('WARNING')).toEqual([])
    await receive(interruption(3))
    await advance(STUCK_TURN_MS * 5)
    expect(logged('WARNING')).toEqual([expect.stringMatching(/^brain: turn 2 still runs 2 s after/)])
    gate.resolve()
  })

  test('that stops in time is not named, and leaves no timer', async () => {
    const { receive, clock } = await call(new Scripted((_msg, { race }) => race(never)))
    await receive(message(2))
    await receive(interruption(2))
    expect([clock.nextDue(), logged('WARNING'), logged()]).toEqual([null, [], []])
  })

  test('only turns through the watermark are, and it never goes back', async () => {
    const aborted: string[] = []
    const { receive } = await call(new Scripted((msg, { signal, race }) => {
      signal.addEventListener('abort', () => void aborted.push(msg.text))
      return race(never)
    }))
    await receive(message(2, '2'), message(3, '3'), message(4, '4'))
    await receive(interruption(3))
    await receive(interruption(1))
    expect(aborted).toEqual(['2', '3'])
    await receive(message(3, 'old'))
    await receive(interruption(4))
    expect(aborted).toEqual(['2', '3', '4'])
  })

  test('is still cut while its cleanup runs, after it broke a rule', async () => {
    let stopped = false
    const { receive } = await call(new Scripted((_msg, { race }) => (async function* () {
      try { yield 'wrong' } finally {
        await race(never).catch(() => (stopped = true))
      }
    })()))
    await receive(message(2))
    expect(stopped).toBe(false)
    await receive(interruption(2))
    expect(stopped).toBe(true)
  })
})

describe('the end', () => {
  test('cuts the turns, and onSessionEnd comes after their cleanup', async () => {
    const brain = new Scripted((_msg, { race }) => (async function* () {
      try { await race(never) } finally {
        await null
        brain.seen.push('cleaned up')
      }
    })())
    const { receive, runner } = await call(brain)
    await receive(message(2, 'a'))
    await runner.cancel()
    expect(brain.seen).toEqual(['message a', 'cleaned up', 'session end'])
  })

  test('waits five seconds for a callback that is stuck, names it, and goes on', async () => {
    const brain = new Scripted()
    brain.onRtvi = () => never
    brain.speak = () => never
    const { receive, advance } = await call(brain)
    await receive(message(2), rtvi('r'))
    brain.seen.length = 0
    await receive(new EndFrame())
    await advance(CLOSE_TIMEOUT_MS - 1)
    expect(brain.seen).toEqual([])
    await advance(1)
    expect(brain.seen).toEqual(['session end'])
    expect(logged('WARNING')).toEqual(['brain: the session closes while this still runs: turn 2, onRtvi'])
  })

  test('an app message that fails because the call ended is no news', async () => {
    const brain = new Scripted()
    brain.onRtvi = async (session) => session.configure({ idle: { timeoutMs: 5000 } })
    const { receive } = await call(brain)
    await receive(rtvi('r'))
    await receive(new EndFrame())
    expect([logged(), logged('DEBUG')]).toEqual([[], expect.arrayContaining(['brain: onRtvi ended with the session'])])
  })

  test('waits five seconds for onSessionEnd', async () => {
    const brain = new Scripted()
    brain.onSessionEnd = () => never
    const { receive, advance, closed } = await call(brain)
    await receive(new EndFrame())
    await advance(CLOSE_TIMEOUT_MS - 1)
    expect(closed).toHaveLength(0)
    await advance(1)
    expect(closed).toHaveLength(1)
    expect(logged('WARNING')).toEqual(['brain: onSessionEnd still runs after 5 s; not waiting'])
  })

  test('an onSessionEnd that fails is logged, and the call ends', async () => {
    const brain = new Scripted()
    brain.onSessionEnd = () => { throw new Error('disk full') }
    const { receive, closed } = await call(brain)
    await receive(new EndFrame())
    expect([closed.length, logged()]).toEqual([1, ['brain: onSessionEnd failed']])
  })

  test('ends a wait for an answer, and leaves no timer', async () => {
    const brain = new Scripted((_msg, _turn, session) => session.configure({ idle: { timeoutMs: 5000 } }))
    const { receive, clock, closed } = await call(brain)
    await receive(message(2))
    await receive(new EndFrame())
    expect([closed.length, clock.nextDue(), logged()]).toEqual([1, null, []])
  })
})

test('an answer reaches a callback that holds the feeder', async () => {
  const brain = new Scripted()
  brain.onFinalize = async () => {
    await brain.session.configure({ idle: { timeoutMs: 5000 } })
    brain.seen.push('configured')
  }
  const { frames, receive } = await call(brain)
  await receive(finalize(1))
  const [request] = ofKind(frames, 'ConfigureFrame')
  await receive(new ResponseFrame({ requestId: request!.requestId, accepted: true }))
  expect(brain.seen).toEqual(['configured'])
})

test('every callback runs in the context of its call, and only a turn has a turn', async () => {
  const contexts: Record<string, unknown> = {}
  const note = (name: string): void => {
    const c = currentCall()
    contexts[name] = c && [c.sessionId, c.agentId, c.turnId, c.turn !== null]
  }
  const brain = new Scripted(() => note('message'))
  brain.onSessionStart = () => note('start')
  brain.onRtvi = () => note('rtvi')
  brain.onFinalize = () => note('finalize')
  brain.onSessionEnd = () => note('end')
  const { adapter } = openAdapter(brain) // without a runner, whose context would hide a gap
  const frames: Frame[] = [startFrame(), message(2), rtvi('r'), finalize(1)]
  for (const frame of frames) await adapter.handleFrame(frame)
  await rest()
  await adapter.close()
  expect(contexts).toEqual({
    start: ['s', 'agent', null, false], message: ['s', 'agent', 2, true], rtvi: ['s', 'agent', null, false],
    finalize: ['s', 'agent', null, false], end: ['s', 'agent', null, false],
  })
})
