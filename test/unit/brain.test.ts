/**
 * Python's `unit/test_brain.py`: the brain, driven through its adapter without a socket. Python
 * sleeps a little and looks; here the clock is moved by hand.
 *
 * Not ported: `the_public_surface_is_deliberate`. The interface check of the bench (layer 1) does it.
 */
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type RTVIMessage, type Session, type Turn, type UserIdle, type UserMessage } from '../../src/index.ts'
import type { Clock } from '../../src/internal/clock.ts'
import { InterruptionFrame, RTVIFrame, UserIdleFrame, UserMessageFrame, WIRE_VERSION } from '../../src/wire/frames.ts'
import { ErrorCode, RTVIType } from '../../src/wire/vocabulary.ts'
import { names, ofKind, openAdapter, rest, started, startFrame, textOf } from '../support/adapter.ts'
import { captureLogs } from '../support/session.ts'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => void (logs = captureLogs()))
afterEach(() => logs.stop())

const GREETING_TURN = 1n
const clientMessage = (t: string) => new RTVIFrame({ type: RTVIType.CLIENT_MESSAGE, data: { t, d: {} } })
const message = (turnId: bigint, text: string) => new UserMessageFrame({ turnId, text })

class StillHere extends Brain {
  override async *onUserMessage() {
    yield new SpeechStart()
    yield new SpeechChunk('still here')
    yield new SpeechEnd()
  }
}

class BrokenSetup extends StillHere {
  override async onSessionStart() {
    throw new Error('the CRM was down')
  }
  override greet() {
    return 'Hi! How can I help?'
  }
}

test('a failed on_session_start never greets', async () => {
  const { frames } = await started(new BrokenSetup())
  expect(textOf(frames)).toBe('')
})

test('a failed on_session_start fails the call', async () => {
  const { frames } = await started(new BrokenSetup())
  expect(ofKind(frames, 'ErrorFrame')).toMatchObject([
    { fatal: true, code: ErrorCode.INTERNAL, message: 'on_session_start failed: the CRM was down' },
  ])
  expect(names(frames).at(-1)).toBe('EndFrame')
})

test('a failed greet fails the call', async () => {
  class BrokenGreeting extends StillHere {
    override async greet(): Promise<string> {
      throw new Error('the model timed out')
    }
  }
  const { frames } = await started(new BrokenGreeting())
  expect(ofKind(frames, 'ErrorFrame')).toMatchObject([{ fatal: true, message: 'greet failed: the model timed out' }])
  expect(names(frames).at(-1)).toBe('EndFrame')
})

class Greeter extends StillHere {
  override async greet() {
    return 'hello'
  }
}

test('the greeting is bound to the session start turn', async () => {
  const { frames } = await started(new Greeter())
  expect(ofKind(frames, 'SpeechStartFrame').map((f) => f.turnId)).toEqual([GREETING_TURN])
})

// ─── The interruption watermark ───────────────────────────────────────────────

class Chatty extends Brain {
  clock!: Clock
  override async *onUserMessage(_session: Session, msg: UserMessage, turn: Turn) {
    yield new SpeechStart()
    for (const word of msg.text.split(' ')) {
      await turn.race(new Promise<void>((resolve) => void this.clock.setTimer(resolve, 10)))
      yield new SpeechChunk(word)
    }
    yield new SpeechEnd()
  }
}

async function chatty() {
  const brain = new Chatty()
  const open = await started(brain)
  brain.clock = open.clock
  return open
}

test('the watermark kills the turn it names', async () => {
  const { adapter, frames, advance } = await chatty()
  await adapter.handleFrame(message(2n, 'one two three four five'))
  await rest()
  await advance(15)
  await adapter.handleFrame(new InterruptionFrame({ throughTurn: 2n }))
  await advance(80)
  expect(textOf(frames)).toBe('one')
})

test('a turn above the watermark keeps the floor', async () => {
  const { adapter, frames, advance } = await chatty()
  await adapter.handleFrame(new InterruptionFrame({ throughTurn: 4n }))
  await adapter.handleFrame(message(5n, 'still mine'))
  await rest()
  await advance(80)
  expect(textOf(frames)).toBe('stillmine')
})

test('a turn already under the watermark never starts', async () => {
  const { adapter, frames, advance } = await chatty()
  await adapter.handleFrame(new InterruptionFrame({ throughTurn: 7n }))
  await adapter.handleFrame(message(6n, 'too late'))
  await rest()
  await advance(80)
  expect(frames).toEqual([])
})

test('the watermark is never echoed', async () => {
  const { adapter, frames, advance } = await chatty()
  await adapter.handleFrame(message(2n, 'one two three'))
  await adapter.handleFrame(new InterruptionFrame({ throughTurn: 2n }))
  await advance(50)
  expect(names(frames)).not.toContain('InterruptionFrame')
})

// ─── onRtvi acts, but never speaks ────────────────────────────────────────────

class Hangup extends StillHere {
  override async onRtvi(session: Session, msg: RTVIMessage) {
    const name = (msg.data as { t: string }).t
    if (name === 'hang_up') session.end('user tapped hang up')
    else if (name === 'refresh') session.dispatch({ type: 'action', command: 'refresh', payload: {} })
  }
}

test('an app message may end the session', async () => {
  const { adapter, frames } = await started(new Hangup())
  await adapter.handleFrame(clientMessage('hang_up'))
  await rest()
  expect(names(frames)).toEqual(['EndFrame'])
})

test('an app message may render', async () => {
  const { adapter, frames } = await started(new Hangup())
  await adapter.handleFrame(clientMessage('refresh'))
  await rest()
  expect(frames).toMatchObject([{ frame: 'RTVIFrame', type: RTVIType.UI_COMMAND, data: { command: 'refresh' } }])
})

test('an app message still may not take the floor', async () => {
  class Talkative extends StillHere {
    // @ts-expect-error a generator where the contract says a promise
    override async *onRtvi() {
      yield new SpeechStart()
      yield new SpeechChunk('I saw you click that')
      yield new SpeechEnd()
    }
  }
  const { adapter, frames } = await started(new Talkative() as unknown as Brain)
  await adapter.handleFrame(clientMessage('anything'))
  await rest()
  expect(frames).toEqual([])
  expect(logs.lines).toMatchObject([{ level: 'ERROR', message: "brain: onRtvi failed for 'client-message'", error: { name: 'WireError' } }])
})

test('a speaking callback that never speaks still runs', async () => {
  class SilentIdle extends StillHere {
    override async onUserIdle(session: Session, idle: UserIdle) {
      if (idle.level >= 3) session.end('idle')
    }
  }
  const { adapter, frames } = await started(new SilentIdle())
  await adapter.handleFrame(new UserIdleFrame({ turnId: 2n, level: 1, idleMs: 5000 }))
  await rest()
  expect(frames).toEqual([])
  await adapter.handleFrame(new UserIdleFrame({ turnId: 3n, level: 3, idleMs: 15000 }))
  await rest()
  expect(names(frames)).toEqual(['EndFrame'])
})

// ─── The wire version ─────────────────────────────────────────────────────────

test('a session that speaks our wire version starts', async () => {
  const { adapter, frames } = openAdapter(new Greeter())
  await adapter.handleFrame(startFrame({ wireVersion: WIRE_VERSION }))
  await rest()
  expect(textOf(frames)).toBe('hello')
})

test.each([
  ['a session that speaks another wire version is refused', WIRE_VERSION + 1],
  ['an older wire version is refused too', WIRE_VERSION - 1],
])('%s', async (_name, wireVersion) => {
  const { adapter, frames } = openAdapter(new Greeter())
  await adapter.handleFrame(startFrame({ wireVersion }))
  await rest()
  expect(names(frames)).toEqual(['ErrorFrame', 'EndFrame'])
  expect(frames[0]).toMatchObject({ fatal: true, code: ErrorCode.WIRE_VERSION })
})
