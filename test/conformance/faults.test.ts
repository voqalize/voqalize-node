/** The kit finds faults: each scenario against a brain that is broken in the one way it looks for. */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import {
  BARGE_SENTINEL,
  CATALOG,
  ConformanceBrain,
  COUNT_SLOWLY,
  GREETING_TEXT,
  RAISE,
  SILENT_PREFIX,
  SPEAK_RAISE_PREFIX,
  STORY_PREFIX,
  TWO,
} from '../../src/conformance/index.ts'
import {
  Brain, SpeechChunk, SpeechEnd, SpeechStart,
  type Finalize, type RTVIMessage, type Session, type Speech, type Turn, type UserIdle, type UserMessage,
} from '../../src/index.ts'
import {
  FinalizeFrame, InterruptionFrame, RTVIFrame, SpeechChunkFrame, SpeechEndFrame, SpeechStartFrame, type Frame,
} from '../../src/wire/frames.ts'
import { captureLogs } from '../support/session.ts'
import { suiteAgainst, type BrainUnderTest, type Line, type Tap } from '../support/kit.ts'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => void (logs = captureLogs()))
afterEach(() => logs.stop())

/** What the report says of the scenarios that failed. */
async function failuresOf(under: BrainUnderTest, only?: string[]): Promise<Record<string, string | null>> {
  const { report } = await suiteAgainst(under, { includeReference: true, only })
  expect(report.results).toHaveLength(only?.length ?? CATALOG.length)
  expect(report.skipped).toBe(0)
  return Object.fromEntries(report.results.filter(({ passed }) => !passed).map(({ name, error }) => [name, error]))
}

type Messages = AsyncGenerator<Speech, void, void>
/** The reference brain, but for what it does when the caller says this. */
const whenTold = (text: string, does: (brain: ConformanceBrain, session: Session, turn: Turn) => Messages) => () =>
  new (class extends ConformanceBrain {
    override async *onUserMessage(session: Session, msg: UserMessage, turn: Turn): Messages {
      if (msg.text !== text) return yield* super.onUserMessage(session, msg, turn)
      this.messages.push({ role: 'user', content: text })
      yield* does(this, session, turn)
    }
  })()

/** The reference brain, but for what it records of what was heard. */
const recording = (record: (messages: ConformanceBrain['messages'], heard: string) => boolean) => () =>
  new (class extends ConformanceBrain {
    override onFinalize(session: Session, fin: Finalize): void {
      if (!record(this.messages, fin.heard)) super.onFinalize(session, fin)
    }
  })()

/** The text of the last thing that the caller said. */
const lastSaid = (messages: ConformanceBrain['messages']): string => messages.findLast(({ role }) => role === 'user')?.content ?? ''

/** Whether the turn of this frame is the one in which the caller says `text`. */
function turnOf(text: string): { see: (frame: Frame) => void; is: (turnId: bigint) => boolean } {
  let turn: bigint | null = null
  return {
    see: (frame) => void (frame.frame === 'UserMessageFrame' && frame.text === text && (turn = frame.turnId)),
    is: (turnId) => turnId === turn,
  }
}

const isDump = (frame: Frame): boolean => frame.frame === 'RTVIFrame' && JSON.stringify(frame.data).includes('__voqal')

/** For each scenario the broken brain, and what the report must say. */
const FAULTS: Record<string, readonly { readonly what: string; readonly under: BrainUnderTest; readonly says: string }[]> = {
  greeting: [{
    what: 'greets without a word, and records that it did',
    under: { tap: () => ({
      fromBrain: (f) => (f.frame === 'SpeechChunkFrame' && f.speechId === 1n ? [] : [f]),
      fromKit: (f) => (f.frame === 'FinalizeFrame' && f.speechId === 1n ? [new FinalizeFrame({ speechId: 1n, heardText: GREETING_TEXT })] : [f]),
    }) },
    says: 'ConformanceError: turn 1: brain produced no LLM text',
  }],
  single_turn: [{
    what: 'never ends its speech',
    under: { tap: () => {
      const turn = turnOf('hello there')
      let speech = 0n
      return {
        fromKit: (f) => (turn.see(f), [f]),
        fromBrain: (f) => {
          if (f.frame === 'SpeechStartFrame' && turn.is(f.turnId)) speech = f.speechId
          return f.frame === 'SpeechEndFrame' && f.speechId === speech ? [] : [f]
        },
      }
    } },
    says: 'ConformanceError: turn 2: the brain opened no bracket, or left one open — a clean turn answers and closes what it opened',
  }, {
    what: 'says nothing',
    under: { brain: whenTold('hello there', async function* () {}) },
    says: 'ConformanceError: turn 2: brain produced no LLM text',
  }, {
    what: 'uses the ids of speech again',
    under: { tap: () => {
      const turn = turnOf('hello there')
      return {
        fromKit: (f) => (turn.see(f), [f]),
        fromBrain: (f) => (f.frame === 'SpeechEndFrame' && f.speechId === 2n
          ? [f, new SpeechStartFrame({ speechId: 2n, turnId: 2n }), new SpeechEndFrame({ speechId: 2n })].slice(0, turn.is(2n) ? 3 : 1) : [f]),
      }
    } },
    // The second one is never told to have ended: both have one id.
    says: 'ConformanceError: turn 2: the brain opened no bracket, or left one open — a clean turn answers and closes what it opened',
  }],
  multi_turn: [{
    what: 'speaks in a turn that nobody opened',
    under: { tap: () => ({
      fromBrain: (f) => (f.frame === 'SpeechChunkFrame' && f.text === 'you said first question'
        ? [f, new SpeechStartFrame({ speechId: 90n, turnId: 52n }), new SpeechEndFrame({ speechId: 90n })] : [f]),
    }) },
    says: 'ConformanceError: brain produced output for turns [52] that Voqalize never opened (opened=[1,2,3]) — no proactive brain speech allowed',
  }],
  two_units_one_turn: [{
    what: 'says both in one piece',
    under: { brain: whenTold(TWO, async function* () {
      yield* [new SpeechStart(), new SpeechChunk('first second'), new SpeechEnd()]
    }) },
    says: 'ConformanceError: expected 2 units for a two-unit turn, saw 1',
  }, {
    what: 'says them in the wrong order',
    under: { brain: whenTold(TWO, async function* () {
      for (const text of ['second', 'first']) yield* [new SpeechStart(), new SpeechChunk(text), new SpeechEnd()]
    }) },
    says: 'ConformanceError: two-unit texts ["second","first"] != ["first","second"]',
  }],
  barge_in: [{
    // The SDK stops by itself, so the line says the rest: 500 ms after the words before, which is 350 after the
    // interruption. Python's kit looks after 250 and passes this one.
    what: 'does not stop when it is interrupted',
    under: { tap: (line) => {
      const turn = turnOf(COUNT_SLOWLY)
      return { fromKit: (f) => {
        turn.see(f)
        if (f.frame === 'InterruptionFrame' && turn.is(f.throughTurn)) {
          line.later(350, () => line.toKit(new SpeechChunkFrame({ speechId: 2n, text: BARGE_SENTINEL })))
        }
        return [f]
      } }
    } },
    says: `ConformanceError: turn 2 unit 2: emitted post-barge-in text "${BARGE_SENTINEL}" — brain kept speaking after cancel`,
  }],
  brain_error_isolated: [{
    what: 'is silent for ever after an error',
    under: { brain: () => {
      let broken = false
      return new (class extends ConformanceBrain {
        override async *onUserMessage(session: Session, msg: UserMessage, turn: Turn): Messages {
          if (broken) return
          broken = msg.text === RAISE
          yield* super.onUserMessage(session, msg, turn)
        }
      })()
    } },
    says: 'ConformanceError: turn 3: brain produced no LLM text',
  }, {
    what: 'apologizes for an error in a turn that nobody opened',
    under: { tap: () => ({
      fromBrain: (f) => (f.frame === 'SpeechChunkFrame' && f.text === 'you said are you still there'
        ? [f, new SpeechStartFrame({ speechId: 90n, turnId: 53n }), new SpeechEndFrame({ speechId: 90n })] : [f]),
    }) },
    says: 'ConformanceError: brain produced output for turns [53] that Voqalize never opened (opened=[1,2,3])',
  }],
  brain_error_after_speech_keeps_heard: [{
    what: 'forgets what was heard before an error',
    under: { brain: recording((messages) => lastSaid(messages).startsWith(SPEAK_RAISE_PREFIX)) },
    says: 'ConformanceError: committed conversation tail [{"role":"assistant","content":"hello"},{"role":"user","content":"speak then raise acknowledged"}] '
      + '!= expected [{"role":"user","content":"speak then raise acknowledged"},{"role":"assistant","content":"acknowledged"}] — heard-truth not recorded correctly',
  }],
  reject_bad_token: [{
    what: 'takes every token',
    under: { acceptsAnyToken: true },
    says: "ConformanceError: brain accepted a wrong-key token (close code null, expected 4000) — auth MUST reject a token it can't verify",
  }, {
    what: 'refuses a bad token with another code',
    under: { acceptsAnyToken: true, tap: (line) => ({ opened: () => {
      if (!line.isTokenGood) line.hangUp(1008, 'no')
    } }) },
    says: "ConformanceError: brain accepted a wrong-key token (close code 1008, expected 4000) — auth MUST reject a token it can't verify",
  }, {
    what: 'refuses a bad token only after 3 s',
    under: { acceptsAnyToken: true, tap: (line) => ({ opened: () => {
      if (!line.isTokenGood) line.later(3_001, () => line.hangUp(4000))
    } }) },
    says: "ConformanceError: brain accepted a wrong-key token (close code null, expected 4000)",
  }],
  heard_truth_conversation: [{
    what: 'records the answer in other words',
    under: { brain: recording((messages, heard) => heard === 'banana' && messages.push({ role: 'assistant', content: 'a banana' }) > 0) },
    says: 'ConformanceError: committed conversation tail [{"role":"assistant","content":"hello"},{"role":"user","content":"say banana"},{"role":"assistant","content":"a banana"}] '
      + '!= expected [{"role":"assistant","content":"hello"},{"role":"user","content":"say banana"},{"role":"assistant","content":"banana"}] — heard-truth not recorded correctly',
  }],
  heard_truth_barge_in: [{
    what: 'records what it wrote and nobody heard',
    under: { brain: recording((messages, heard) => lastSaid(messages) === COUNT_SLOWLY
      && messages.push({ role: 'assistant', content: `${heard}${BARGE_SENTINEL}` }) > 0) },
    says: `ConformanceError: barged-in assistant message committed the un-heard tail: [{"role":"assistant","content":"one. two. three. ${BARGE_SENTINEL}"}]`,
  }, {
    what: 'records less than was heard',
    under: { brain: recording((messages) => lastSaid(messages) === COUNT_SLOWLY && messages.push({ role: 'assistant', content: 'one. ' }) > 0) },
    says: 'ConformanceError: committed heard "one. " != driver-finalized heard-truth "one. two. three. "',
  }],
  heard_truth_multi_interruption: [{
    what: 'forgets an answer that was cut',
    under: { brain: recording((messages) => lastSaid(messages) === `${STORY_PREFIX}jack and jill`) },
    says: 'ConformanceError: committed conversation does not match heard-truth\n'
      + '  got:      [{"role":"assistant","content":"hello"},{"role":"user","content":"tell me beanstalk"},',
  }],
  heard_truth_barge_in_before_audio: [{
    what: 'records an empty answer',
    under: { brain: recording((messages, heard) => lastSaid(messages).startsWith(SILENT_PREFIX) && messages.push({ role: 'assistant', content: heard }) > 0) },
    says: 'ConformanceError: committed conversation does not match heard-truth\n'
      + '  got:      [{"role":"assistant","content":"hello"},{"role":"user","content":"wait then nothing"},{"role":"assistant","content":""}]\n'
      + '  expected: [{"role":"assistant","content":"hello"},{"role":"user","content":"wait then nothing"}]',
  }, {
    what: 'speaks before it could have thought',
    under: { tap: () => {
      const turn = turnOf(`${SILENT_PREFIX}nothing`)
      return {
        fromKit: (f) => (turn.see(f), f.frame === 'FinalizeFrame' && f.heardText === 'x' ? [new FinalizeFrame({ speechId: f.speechId })] : [f]),
        fromBrain: (f) => (f.frame === 'SpeechStartFrame' && turn.is(f.turnId) ? [f, new SpeechChunkFrame({ speechId: f.speechId, text: 'x' })] : [f]),
      }
    } },
    says: 'ConformanceError: expected empty heard-truth for a pre-audio barge-in, got "x"',
  }],
  speech_cancel: [{
    what: 'goes on with speech that it took back',
    under: { tap: () => ({
      fromBrain: (f) => (f.frame === 'SpeechCancelFrame' ? [f, new SpeechChunkFrame({ speechId: f.speechId, text: 'x' })] : [f]),
    }) },
    says: 'ConformanceError: unit 2 sent frames after its SpeechCancel — a cancel closes the unit',
  }, {
    what: 'takes the same speech back twice',
    under: { tap: () => ({ fromBrain: (f) => (f.frame === 'SpeechCancelFrame' ? [f, f] : [f]) }) },
    says: 'ConformanceError: expected one SpeechCancel for unit 2, saw [2,2]',
  }],
  action_dispatch: [{
    what: 'sends the fields of an action beside its name',
    under: { tap: () => ({
      fromBrain: (f) => (f.frame === 'RTVIFrame' && !isDump(f) ? [new RTVIFrame({ type: f.type, data: { command: 'open_panel', foo: 'bar' } })] : [f]),
    }) },
    says: "ConformanceError: ui-command payload is not the action's fields: null",
  }, {
    what: 'sends an action twice',
    under: { tap: () => ({ fromBrain: (f) => (f.frame === 'RTVIFrame' && !isDump(f) ? [f, f] : [f]) }) },
    says: "ConformanceError: expected exactly one 'open_panel' ui-command, saw 2",
  }],
  app_message_delivery: [{
    what: 'loses a message of the app',
    under: { tap: () => ({
      fromKit: (f) => (f.frame === 'RTVIFrame' && JSON.stringify(f.data).includes('cart_opened') ? [] : [f]),
    }) },
    says: "ConformanceError: client message 'cart_opened' not delivered to the brain: []",
  }],
  user_idle: [{
    what: 'does not look at the level',
    under: { brain: () => new (class extends ConformanceBrain {
      override onUserIdle(session: Session, idle: UserIdle, turn: Turn): Messages {
        return super.onUserIdle(session, { ...idle, level: 1 }, turn)
      }
    })() },
    says: 'ConformanceError: idle nudge "still there 1" != "still there 2" (escalation level not carried?)',
  }, {
    what: 'leaves speech open that it began for a quiet caller',
    under: { tap: () => {
      let speech = 0n
      return { fromBrain: (f) => {
        if (f.frame === 'SpeechChunkFrame' && f.text.startsWith('still there')) speech = f.speechId
        return f.frame === 'SpeechEndFrame' && f.speechId === speech ? [] : [f]
      } }
    } },
    says: 'ConformanceError: turn 2: the brain opened no bracket, or left one open',
  }],
  app_message_never_speaks: [{
    what: 'takes a message of the app for something that was said',
    under: { brain: () => new (class extends ConformanceBrain {
      override onRtvi(session: Session, msg: RTVIMessage): void {
        if (JSON.stringify(msg.data).includes('form_submitted')) this.messages.push({ role: 'assistant', content: 'Thanks!' })
        super.onRtvi(session, msg)
      }
    })() },
    says: 'ConformanceError: an app message changed the context: [{"role":"assistant","content":"hello"}] → '
      + '[{"role":"assistant","content":"hello"},{"role":"assistant","content":"Thanks!"}]',
  }],
}

test('a greeting that is left open fails', async () => {
  const under: BrainUnderTest = { tap: () => ({
    fromBrain: (f) => (f.frame === 'SpeechEndFrame' && f.speechId === 1n ? [f, new SpeechStartFrame({ speechId: 90n, turnId: 1n })] : [f]),
  }) }
  expect(await failuresOf(under, ['greeting'])).toEqual({
    greeting: 'ConformanceError: turn 1 unit 90: bracket opened (SpeechStart) but never closed (SpeechEnd) — one-bracket-per-unit violated',
  })
})

test('a brain that uses an id of speech from an earlier turn again fails', async () => {
  const under: BrainUnderTest = { tap: () => ({
    fromBrain: (f) => ('speechId' in f && f.speechId === 2n && f.frame === 'SpeechEndFrame'
      ? [f, new SpeechStartFrame({ speechId: 1n, turnId: 2n }), new SpeechEndFrame({ speechId: 1n })] : [f]),
  }) }
  expect(await failuresOf(under, ['single_turn'])).toEqual({
    single_turn: 'ConformanceError: turn 2: speech ids [2,1] are not strictly increasing / unique',
  })
})

test('each call has an id of its own', async () => {
  const ids: string[] = []
  await failuresOf({ tap: () => ({ fromKit: (f) => (f.frame === 'SessionStartFrame' && ids.push(f.sessionId), [f]) }) })
  expect(ids).toHaveLength(16) // the call with the bad token never starts
  expect(new Set(ids).size).toBe(16)
  expect(ids.every((id) => /^conf-[0-9a-f]{12}$/.test(id))).toBe(true)
})

test('a brain with ids of speech near 2^64 passes', async () => {
  const far = 2n ** 64n - 100n
  const moved = (by: bigint) => (f: Frame): Frame[] => ('speechId' in f ? [Object.assign(f, { speechId: f.speechId + by })] : [f])
  const under: BrainUnderTest = { tap: () => ({ fromBrain: moved(far), fromKit: moved(-far) }) }
  // The brain itself counts from 1, so what it tells of a cancel is not the id that the kit saw.
  expect(Object.keys(await failuresOf(under))).toEqual(['speech_cancel'])
})

test('there is a broken brain for every scenario', () => {
  expect(Object.keys(FAULTS)).toEqual(CATALOG.map(({ name }) => name))
})

test('the reference brain has no fault', async () => {
  expect(await failuresOf({})).toEqual({})
})

describe.each(Object.entries(FAULTS))('%s', (name, faults) => {
  test.each(faults)('and nothing else fails for a brain that $what', async ({ under, says }) => {
    const failures = await failuresOf(under)
    expect(Object.keys(failures)).toEqual([name])
    expect(failures[name]!.slice(0, says.length)).toBe(says)
  })
})

test('a brain that sends an interruption back fails wherever one was sent', async () => {
  const echo = (line: Line): Tap => ({
    fromKit: (f) => (f.frame === 'InterruptionFrame' && line.toKit(new InterruptionFrame({ throughTurn: f.throughTurn })), [f]),
  })
  const failures = await failuresOf({ tap: echo })
  expect(Object.keys(failures)).toEqual([
    'barge_in', 'heard_truth_barge_in', 'heard_truth_multi_interruption', 'heard_truth_barge_in_before_audio',
  ])
  expect(new Set(Object.values(failures))).toEqual(new Set(['ConformanceError: brain echoed InterruptionFrame — the watermark is V→B only']))
})

// ─── Brains that do not work at all ──────────────────────────────────────────

const RUBBISH = Uint8Array.of(0xff, 0xff, 0xff)
const everything = CATALOG.map(({ name }) => name)
/** From the caller's first words on. */
const atFirstWords = (does: () => void): Tap => ({ fromKit: (f) => (f.frame === 'UserMessageFrame' ? (does(), []) : [f]) })

test.each<{ what: string; under: BrainUnderTest; greeting: string | null; single: string }>([
  {
    what: 'closes at once',
    under: { tap: (line) => ({ opened: () => line.hangUp(1011, 'boom') }) },
    greeting: 'ConnectionClosedError: received 1011 (internal error) boom; then sent 1011 (internal error) boom',
    single: 'ConnectionClosedError: received 1011 (internal error) boom; then sent 1011 (internal error) boom',
  },
  {
    what: 'dies at the first words',
    under: { tap: (line) => atFirstWords(() => line.hangUp(1006)) },
    greeting: null,
    single: 'ConformanceError: turn 2: brain produced no LLM text',
  },
  {
    what: 'never answers',
    under: { tap: () => ({ fromKit: () => [] }) },
    greeting: 'ConformanceError: brain did not greet on session start',
    single: 'ConformanceError: turn 2: brain produced no LLM text',
  },
  {
    what: 'hangs at the first words',
    under: { tap: () => atFirstWords(() => {}) },
    greeting: null,
    single: 'ConformanceError: turn 2: brain produced no LLM text',
  },
  {
    what: 'sends only rubbish',
    under: { tap: () => ({ fromBrain: () => [RUBBISH] }) },
    greeting: 'ConformanceError: the brain sent something that is no message of the wire: Envelope parse failed',
    single: 'ConformanceError: the brain sent something that is no message of the wire: Envelope parse failed',
  },
  {
    what: 'sends only texts',
    under: { tap: () => ({ fromBrain: () => [new Uint8Array()] }) },
    greeting: 'ConformanceError: brain did not greet on session start',
    single: 'ConformanceError: turn 2: brain produced no LLM text',
  },
])('a brain that $what fails, in time and with a report', async ({ under, greeting, single }) => {
  const { report, tookMs } = await suiteAgainst(under, { includeReference: true })
  const errors = Object.fromEntries(report.results.map(({ name, error }) => [name, error]))
  expect(Object.keys(errors)).toEqual(everything)
  if (greeting === null) expect(errors['greeting']).toBeNull()
  else expect(errors['greeting']).toContain(greeting)
  expect(errors['single_turn']).toContain(single)
  expect(report.ok).toBe(false)
  // Whoever dies or sends rubbish is not waited for, and else each wait has its limit.
  expect(tookMs).toBeLessThan(17 * 25_000)
  for (const { name, durationMs } of report.results) expect(durationMs, name).toBeLessThan(25_000)
})

test('a brain that never stops to speak is not waited for for ever', async () => {
  class Endless extends ConformanceBrain {
    override async *onUserMessage(_session: Session, _msg: UserMessage, turn: Turn): Messages {
      yield new SpeechStart()
      for (;;) {
        yield new SpeechChunk('and ')
        await turn.race(new Promise<void>((resolve) => void this.clock.setTimer(resolve, 100)))
      }
    }
  }
  const { report } = await suiteAgainst({ brain: () => new Endless() }, { only: ['single_turn'], includeReference: false })
  expect(report.results[0]).toMatchObject({ passed: false, error: expect.stringContaining('left one open') as string })
  expect(report.results[0]!.durationMs).toBeLessThan(11_000)
})

test('rubbish at the very end of a scenario fails it, and the next one runs', async () => {
  const under: BrainUnderTest = { tap: () => ({
    fromBrain: (f) => (f.frame === 'RTVIFrame' && !isDump(f) ? [f, RUBBISH] : [f]),
  }) }
  const { report } = await suiteAgainst(under, { includeReference: true, only: ['action_dispatch', 'user_idle'] })
  expect(report.results).toMatchObject([
    { name: 'action_dispatch', passed: false, error: expect.stringContaining('no message of the wire') as string },
    { name: 'user_idle', passed: true, error: null },
  ])
})

test('rubbish as the last thing before the end is told by close', async () => {
  // It answers the last question, and only then sends what nobody can read.
  const under: BrainUnderTest = { tap: () => ({
    fromBrain: (f) => (f.frame === 'RTVIFrame' && isDump(f) ? [f, RUBBISH] : [f]),
  }) }
  const { report } = await suiteAgainst(under, { includeReference: true, only: ['heard_truth_conversation'] })
  expect(report.results).toMatchObject([{ passed: false, error: expect.stringContaining('no message of the wire') as string }])
  expect(report.results[0]!.traceback).toContain('ConformanceError')
})

test.each<[string, unknown, string]>([
  ['no messages', {}, "reference brain state has no 'messages' list to inspect"],
  ['a text for the messages', { messages: 'hello' }, "reference brain state has no 'messages' list to inspect"],
  ['a message that is a text', { messages: ['hello'] }, 'reference brain state has "hello" where an object must be'],
  ['a list', [1], 'reference brain state has [1] where an object must be'],
  ['nothing', null, "reference brain state has no 'messages' list to inspect"],
])('a brain that tells %s of its state fails with a clear message', async (_, payload, says) => {
  const under: BrainUnderTest = { tap: () => ({
    fromBrain: (f) => (isDump(f) && f.frame === 'RTVIFrame' ? [new RTVIFrame({ type: f.type, data: { command: '__voqal.conformance.state', payload } })] : [f]),
  }) }
  const failures = await failuresOf(under, ['heard_truth_barge_in'])
  expect(failures).toEqual({ heard_truth_barge_in: `ConformanceError: ${says}` })
})

test('a brain that does not tell its state', async () => {
  const under: BrainUnderTest = { tap: () => ({ fromBrain: (f) => (isDump(f) ? [] : [f]) }) }
  expect(await failuresOf(under, ['heard_truth_conversation'])).toEqual({
    heard_truth_conversation: 'TimeoutError: brain did not echo __voqal.conformance.state',
  })
})

test('a brain that tells its state only once does not pass with the old one', async () => {
  const under: BrainUnderTest = { tap: () => {
    let told = false
    return { fromBrain: (f) => {
      if (!isDump(f)) return [f]
      const again = told
      told = true
      return again ? [] : [f]
    } }
  } }
  expect(await failuresOf(under, ['app_message_never_speaks'])).toEqual({
    app_message_never_speaks: 'TimeoutError: brain did not echo __voqal.conformance.state',
  })
})

test('a brain whose code does not even make a brain', async () => {
  const { report } = await suiteAgainst({ brain: () => undefined as unknown as Brain }, { includeReference: false })
  expect(report.results.find(({ name }) => name === 'greeting')).toMatchObject({ passed: false })
})
