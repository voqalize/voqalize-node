/** `runSession` over the fake socket and the test clock: how a session ends, and what holds it. */
import type { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import { FakeSocket } from '../../parity/runners/fake/socket.ts'
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type Session, type Speaking, type UserMessage } from '../../src/index.ts'
import { SessionRejected } from '../../src/errors.ts'
import type { Channel, SessionSocket } from '../../src/hosting/channel.ts'
import type { RunSessionOptions } from '../../src/hosting/options.ts'
import { FLUSH_TIMEOUT_MS, hostSession, runSession, runSessionWith, STALL_TIMEOUT_MS } from '../../src/hosting/run-session.ts'
import { currentCall } from '../../src/internal/context.ts'
import { DEFAULT_PRIORITY_MAX } from '../../src/internal/lanes.ts'
import { SessionRunner } from '../../src/internal/runner.ts'
import {
  CancelFrame, EndFrame, FinalizeFrame, InterruptionFrame, ResponseFrame, RTVIFrame, SessionStartFrame, UserMessageFrame, type Frame,
} from '../../src/wire/frames.ts'
import { WireSerializer } from '../../src/wire/serializer.ts'
import { captureLogs } from '../support/session.ts'
import { advance, Endpoint, quiet, watch } from '../support/net.ts'
import { bearer, makeKeys } from '../support/token.ts'

const wire = new WireSerializer()
const start = () => new SessionStartFrame({ sessionId: 's', turnId: 1n })

class Talker extends Brain {
  readonly calls: string[] = []
  onEnd: (session: Session) => void | Promise<void> = () => {}
  override async *onUserMessage(_session: Session, msg: UserMessage): Speaking {
    this.calls.push(msg.text)
    yield new SpeechStart()
    yield new SpeechChunk(msg.text)
    yield new SpeechEnd()
  }
  override async onSessionEnd(session: Session): Promise<void> {
    this.calls.push('end')
    await this.onEnd(session)
    this.calls.push('end done')
  }
}

function run(options: { stop?: AbortSignal; queueSize?: number; brain?: Talker; socket?: FakeSocket } = {}) {
  const { stop, queueSize, brain = new Talker(), socket = new FakeSocket() } = options
  const clock = new FakeClock()
  const over = watch(
    runSessionWith(socket, { brain: () => brain, sessionId: 's', allowUnverified: true, queueSize }, { clock, stop }),
  )
  const frames = (): Frame[] => socket.take().map((bytes) => wire.deserializeMessage(bytes)!)
  const send = async (...sent: Frame[]) => {
    for (const frame of sent) socket.receive(wire.serialize(frame))
    await quiet(12)
  }
  return { socket, brain, clock, over, frames, send }
}

/** Nothing of a call may stay: no listener on its socket, no timer. */
function expectNothingLeft(socket: EventEmitter, clock: FakeClock, own: string[] = []): void {
  expect(socket.eventNames().filter((name) => !own.includes(String(name)))).toEqual([])
  expect(clock.nextDue(), 'a timer is still set').toBeNull()
}

let logs: ReturnType<typeof captureLogs>
beforeEach(() => void (logs = captureLogs()))
afterEach(() => logs.stop())
const logged = (text: string) => logs.lines.filter((line) => line.message.includes(text))

test('the context of a call says that it is over: after its turns were cut, before onSessionEnd', async () => {
  const seen: string[] = []
  class Watches extends Talker {
    override onSessionStart() {
      const signal = currentCall()!.over!.signal
      seen.push(String(signal.aborted))
      signal.addEventListener('abort', () => void seen.push((signal.reason as Error).name))
    }
    override async *onUserMessage(): Speaking {
      const { signal } = currentCall()!.turn!
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(void seen.push('turn cut'))))
    }
    override async onSessionEnd() { seen.push('end') }
  }
  const { send } = run({ brain: new Watches() })
  await send(start(), new UserMessageFrame({ turnId: 2n, text: 'hi' }))
  expect(seen).toEqual(['false'])
  await send(new EndFrame())
  await quiet()
  expect(seen).toEqual(['false', 'turn cut', 'AbortError', 'end'])
})

test('a socket that closes ends the session, after onSessionEnd, and nothing is left', async () => {
  const { socket, brain, clock, over, frames, send } = run()
  const gate = Promise.withResolvers<void>()
  brain.onEnd = () => gate.promise
  await send(start(), new UserMessageFrame({ turnId: 2n, text: 'hello' }))
  expect(frames().map((f) => f.frame)).toEqual(['SpeechStartFrame', 'SpeechChunkFrame', 'SpeechEndFrame'])
  socket.drop()
  await quiet(12)
  expect([over.state, brain.calls]).toEqual(['pending', ['hello', 'end']])
  gate.resolve()
  await quiet(12)
  expect([over.state, brain.calls.at(-1)]).toEqual(['resolved', 'end done'])
  expectNothingLeft(socket, clock)
})

test('a request of onSessionEnd fails at once when the socket is closed, and is sent when it is open', async () => {
  for (const [open, want] of [[false, 'AbortError'], [true, 'answered']] as const) {
    const { socket, brain, clock, over, frames, send } = run()
    let seen = ''
    brain.onEnd = (session) => session.configure({}).then(() => void (seen = 'answered'), (error: Error) => void (seen = error.name))
    await send(start())
    if (open) {
      await send(new EndFrame())
      await send(new ResponseFrame({ requestId: 1n, accepted: true }))
    } else socket.drop()
    await quiet(12)
    expect([seen, over.state, frames().map((f) => f.frame)]).toEqual([want, 'resolved', open ? ['ConfigureFrame'] : []])
    if (open) socket.drop()
    await quiet(3)
    expectNothingLeft(socket, clock)
  }
})

test.each([['EndFrame', new EndFrame()], ['CancelFrame', new CancelFrame()]])(
  'after an %s the session is over when its closing is, and the socket stays open',
  async (_name, last) => {
    const { socket, brain, clock, over, send } = run()
    const gate = Promise.withResolvers<void>()
    brain.onEnd = () => gate.promise
    await send(start(), last)
    expect(over.state).toBe('pending')
    gate.resolve()
    await quiet(12)
    expect([over.state, socket.closedBySdk, brain.calls]).toEqual(['resolved', null, ['end', 'end done']])
    // The socket is the caller's again, and only its errors are still taken care of.
    expect(socket.listenerCount('message')).toBe(0)
    socket.emit('error', new Error('late'))
    socket.drop()
    await quiet(3)
    expectNothingLeft(socket, clock)
  },
)

test('an onSessionEnd that hangs is given 5 s, also when the socket closes meanwhile', async () => {
  const { socket, brain, clock, over, send } = run()
  brain.onEnd = () => new Promise(() => {})
  await send(start(), new EndFrame())
  socket.drop()
  await quiet(12)
  await advance(clock, 4_999)
  expect(over.state).toBe('pending')
  await advance(clock, 1)
  await quiet(12)
  expect(over.state).toBe('resolved')
  expectNothingLeft(socket, clock)
})

test('a socket that closes during the closing does not cut short the 5 s of a hook that still runs', async () => {
  class Stuck extends Talker {
    override onRtvi(): Promise<void> {
      return new Promise(() => {})
    }
  }
  const { socket, brain, clock, over, send } = run({ brain: new Stuck() })
  await send(start(), new RTVIFrame({ type: 'client-message', data: {} }))
  await send(new EndFrame())
  socket.drop()
  await quiet(12)
  await advance(clock, 4_999)
  await quiet(12)
  expect(brain.calls).toEqual([])
  await advance(clock, 1)
  await quiet(12)
  expect([brain.calls, over.state]).toEqual([['end', 'end done'], 'resolved'])
})

describe('a peer that stopped reading', () => {
  test('gets what was queued before the end, when it reads again', async () => {
    const { socket, over, frames, send } = run()
    await send(start())
    socket.hold(true)
    await send(new UserMessageFrame({ turnId: 2n, text: 'last words' }))
    await send(new EndFrame())
    expect(over.state).toBe('pending')
    socket.hold(false)
    await quiet(12)
    expect(over.state).toBe('resolved')
    expect(frames().map((f) => f.frame)).toEqual(['SpeechStartFrame', 'SpeechChunkFrame', 'SpeechEndFrame'])
    expect(socket.closedBySdk).toBeNull()
  })

  test('holds the end of a session for 5 s, and is then dropped', async () => {
    const { socket, clock, over, send } = run()
    await send(start())
    socket.hold(true)
    await send(new UserMessageFrame({ turnId: 2n, text: 'last words' }))
    await send(new EndFrame())
    await advance(clock, FLUSH_TIMEOUT_MS - 1)
    expect([over.state, socket.closedBySdk]).toEqual(['pending', null])
    await advance(clock, 1)
    await quiet(12)
    expect([over.state, socket.closedBySdk]).toEqual(['resolved', 1006])
    expectNothingLeft(socket, clock)
  })

  test('ends a running session after 40 s in which nothing left', async () => {
    const { socket, brain, clock, over, send } = run()
    await send(start())
    await advance(clock, 30_000)
    socket.hold(true)
    await send(new UserMessageFrame({ turnId: 2n, text: 'unheard' }))
    await advance(clock, STALL_TIMEOUT_MS - 1)
    expect(over.state).toBe('pending')
    await advance(clock, 1)
    await quiet(12)
    expect([over.state, socket.closedBySdk, brain.calls.at(-1)]).toEqual(['resolved', 1006, 'end done'])
    expect(logged('has stopped reading')).toHaveLength(1)
    expectNothingLeft(socket, clock)
  })

  test('is not dropped while it still takes something', async () => {
    const { socket, clock, over, send } = run()
    await send(start())
    for (let turn = 2n; turn < 8n; turn++) {
      socket.hold(true)
      await send(new UserMessageFrame({ turnId: turn, text: 'slow' }))
      await advance(clock, STALL_TIMEOUT_MS - 1_000)
      socket.hold(false)
      await quiet(12)
    }
    expect([over.state, socket.closedBySdk]).toEqual(['pending', null])
    socket.drop()
    await quiet(12)
    expectNothingLeft(socket, clock)
  })
})

test('a peer that takes one message every 30 s is slow and not gone', async () => {
  const taken: (() => void)[] = []
  const socket = new FakeSocket()
  vi.spyOn(socket, 'send').mockImplementation((_data, _options, callback) => void taken.push(() => callback!()))
  const { clock, over, send } = run({ socket })
  await send(start(), new UserMessageFrame({ turnId: 2n, text: 'a' }))
  await send(new UserMessageFrame({ turnId: 3n, text: 'b' }))
  expect(taken).toHaveLength(6)
  for (const take of taken.slice(0, 5)) {
    await advance(clock, 30_000)
    take()
    await quiet(3)
  }
  expect([over.state, socket.closedBySdk]).toEqual(['pending', null])
  // The last one never leaves.
  await advance(clock, STALL_TIMEOUT_MS)
  await quiet(12)
  expect([over.state, socket.closedBySdk]).toEqual(['resolved', 1006])
})

test('a channel whose send fails while recv waits: the session goes on listening, as in Python', async () => {
  const brain = new Talker()
  const [mine, theirs] = Endpoint.pair()
  const send = vi.spyOn(mine, 'send').mockRejectedValue(new Error('broken pipe'))
  const over = watch(runSession(mine, { brain: () => brain, sessionId: 's', allowUnverified: true }))
  const say = (turnId: bigint, text: string) => theirs.send(wire.serialize(new UserMessageFrame({ turnId, text })))
  await theirs.send(wire.serialize(start()))
  await say(2n, 'one')
  await quiet(12)
  await say(3n, 'two')
  await quiet(12)
  // The writer has stopped for good after its first failure, and what is said later is not sent.
  expect([over.state, brain.calls]).toEqual(['pending', ['one', 'two']])
  const attempts = send.mock.calls.length
  await say(4n, 'three')
  await quiet(12)
  expect(send.mock.calls.length).toBe(attempts)
  theirs.close()
  await quiet(12)
  expect([over.state, brain.calls.at(-1)]).toEqual(['resolved', 'end done'])
})

test('a channel whose send fails: an End still ends the session at once', async () => {
  const brain = new Talker()
  const [mine, theirs] = Endpoint.pair()
  vi.spyOn(mine, 'send').mockRejectedValue(new Error('broken pipe'))
  const over = watch(runSession(mine, { brain: () => brain, sessionId: 's', allowUnverified: true }))
  for (const frame of [start(), new UserMessageFrame({ turnId: 2n, text: 'one' }), new EndFrame()]) {
    await theirs.send(wire.serialize(frame))
  }
  await quiet(20)
  expect(over.state).toBe('resolved')
})

test('stop ends the session from this side, and sends what is queued', async () => {
  const stopping = new AbortController()
  const { socket, brain, clock, over, frames, send } = run({ stop: stopping.signal })
  await send(start())
  socket.hold(true)
  await send(new UserMessageFrame({ turnId: 2n, text: 'bye' }))
  stopping.abort()
  await quiet(12)
  expect(over.state).toBe('pending')
  socket.hold(false)
  await quiet(12)
  expect([over.state, brain.calls, frames().length]).toEqual(['resolved', ['bye', 'end', 'end done'], 3])
  socket.drop()
  await quiet(3)
  expectNothingLeft(socket, clock)
})

test('a stop that came before the session ends it too', async () => {
  const { over } = run({ stop: AbortSignal.abort() })
  await quiet(12)
  expect(over.state).toBe('resolved')
})

test('text, empty and broken messages are skipped, and the session goes on', async () => {
  const { socket, brain, over, send } = run()
  await send(start())
  socket.emit('message', Buffer.from('hello'), false)
  socket.receive(new Uint8Array())
  socket.receive(Uint8Array.of(0xff, 0xff, 0xff))
  await send(new UserMessageFrame({ turnId: 2n, text: 'still here' }))
  expect([over.state, brain.calls]).toEqual(['pending', ['still here']])
  expect(logged('received TEXT frame')).toMatchObject([{ level: 'WARNING' }])
  expect(logged('malformed payload')).toMatchObject([{ level: 'ERROR' }])
})

test('no message is lost that arrives while the socket is handed over', async () => {
  const socket = new FakeSocket()
  socket.receive(wire.serialize(start()))
  socket.receive(wire.serialize(new UserMessageFrame({ turnId: 2n, text: 'early' })))
  const { brain } = run({ socket })
  await quiet(12)
  expect([brain.calls, socket.lost]).toEqual([['early'], 0])
})

test('a queue full of control frames ends the session with its error, after onSessionEnd', async () => {
  class Busy extends Talker {
    override onFinalize(): Promise<void> {
      return new Promise(() => {})
    }
  }
  const { socket, brain, clock, over, send } = run({ brain: new Busy() })
  await send(start(), new FinalizeFrame({ speechId: 1n, heardText: '' }))
  for (let i = 0; i <= DEFAULT_PRIORITY_MAX; i++) await send(new InterruptionFrame({ throughTurn: 1n }))
  await advance(clock, 5_000)
  await quiet(12)
  expect([over.state, brain.calls]).toEqual(['rejected', ['end', 'end done']])
  socket.drop()
  await quiet(3)
  expectNothingLeft(socket, clock)
})

test('a refused socket that fails before its owner has closed it does not end the process', async () => {
  const socket = new FakeSocket()
  const refused = runSession(socket, { brain: () => new Talker(), sessionId: 's' } as unknown as RunSessionOptions)
  await expect(refused).rejects.toThrow(TypeError)
  socket.emit('error', new Error('reset'))
  expect(logged('the socket failed')).toHaveLength(1)
  expect(socket.listenerCount('message')).toBe(0)
  socket.drop()
  await quiet(3)
  expect(socket.eventNames()).toEqual([])
})

test('what goes wrong is a rejection, never a throw, and one that nobody waits for is quiet', async () => {
  const bad: [unknown, unknown][] = [
    [{}, { brain: () => new Talker(), sessionId: 's', allowUnverified: true }],
    [new FakeSocket(), { brain: () => {}, sessionId: 's', allowUnverified: true }],
    [new FakeSocket(), { brain: () => { throw new Error('no brain') }, sessionId: 's', allowUnverified: true }],
  ]
  const messages = [/WebSocket of the ws package/, /must be a function that returns a new Brain/, /no brain/]
  for (const [i, [socket, options]] of bad.entries()) {
    const call = () => runSession(socket as Channel | SessionSocket, options as RunSessionOptions)
    void call()
    await expect(call()).rejects.toThrow(messages[i])
  }
  await quiet(3)
})

test('hostSession gives the brain the identity that its caller checked', async () => {
  const socket = new FakeSocket()
  const seen: unknown[] = []
  class Named extends Talker {
    override onSessionStart(session: Session): void {
      seen.push(session.agentId)
    }
  }
  const brain = (identity: unknown) => (seen.push(identity), new Named())
  const over = hostSession(socket, { brain, sessionId: 's', identity: { agentId: 'a' }, clock: new FakeClock() })
  socket.receive(wire.serialize(start()))
  await quiet(12)
  socket.drop()
  await over
  expect(seen).toEqual([{ agentId: 'a' }, 'a'])
})

test('a brain that is kept after its call does not keep what was not sent', async () => {
  const runners = vi.spyOn(SessionRunner.prototype, 'start')
  const { socket, over, send } = run()
  await send(start())
  socket.hold(true)
  await send(new UserMessageFrame({ turnId: 2n, text: 'a' }), new UserMessageFrame({ turnId: 3n, text: 'b' }))
  const runner = runners.mock.contexts[0] as SessionRunner
  runners.mockRestore()
  expect(runner.outEmpty).toBe(false)
  socket.drop()
  await quiet(12)
  expect([over.state, runner.outEmpty]).toEqual(['resolved', true])
})

test('a good token that names no agent is refused', async () => {
  const keys = makeKeys()
  const begin = (claims: Record<string, unknown>) => {
    const brain = vi.fn(() => new Talker())
    const token = bearer(keys, 's', claims)
    const over = watch(runSession(new FakeSocket(), { brain, sessionId: 's', token, publicKeys: keys.publicPem, expectAgent: ['mine', 'other'] }))
    return { over, brain }
  }
  const named = begin({ agent_id: 'mine' })
  const nameless = [{}, { agent_id: '' }, { agent_id: null }].map(begin)
  await quiet(3)
  expect([named.over.state, named.brain.mock.calls.length]).toEqual(['pending', 1])
  for (const { over, brain } of nameless) {
    expect(over.error).toBeInstanceOf(SessionRejected)
    expect(brain).not.toHaveBeenCalled()
  }
})

test('the cause of a hook that failed is in the log', async () => {
  const cause = new Error('no database')
  class Broken extends Talker {
    override onSessionStart(): void {
      throw cause
    }
  }
  const { send } = run({ brain: new Broken() })
  await send(start())
  expect(logged('on_session_start failed')).toMatchObject([{ level: 'ERROR', error: cause }])
})
