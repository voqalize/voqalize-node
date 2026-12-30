/** Two calls in one process: an app event that is refused in one is dropped, and nothing else happens. */
import process from 'node:process'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { FakeClock } from '../parity/runners/fake/clock.ts'
import { hostSession } from '../src/hosting/run-session.ts'
import {
  AppEvents, Brain, defineEvent, RTVIType, SpeechChunk, SpeechEnd, SpeechStart, type RTVIMessage, type Session, type UserMessage,
} from '../src/index.ts'
import { EndFrame, RTVIFrame, SessionStartFrame, UserMessageFrame, type Frame } from '../src/wire/frames.ts'
import { WireSerializer } from '../src/wire/index.ts'
import { rest } from './support/adapter.ts'
import { captureLogs } from './support/session.ts'

/** A schema that takes everything: only the SDK stands in the way. */
const LAX = {
  '~standard': {
    version: 1,
    vendor: 'none',
    validate: (value: unknown) => ({ value }),
    jsonSchema: {
      input: () => ({ type: 'object', properties: { id: { type: 'integer' }, price: { type: 'number' } } }),
      output: () => ({}),
    },
  },
}
const EVENTS = new AppEvents(
  defineEvent('set', z.object({ id: z.int(), price: z.number() })),
  defineEvent('lax', LAX as never),
)

class Shop extends Brain {
  readonly seen: unknown[] = []
  readonly got: unknown[] = []
  readonly errors: unknown[] = []
  override async greet() {
    return null
  }
  override async onRtvi(_session: Session, msg: RTVIMessage) {
    this.seen.push((msg.data as { payload: unknown }).payload)
    this.got.push(EVENTS.parse(msg))
  }
  override async *onUserMessage(_session: Session, message: UserMessage) {
    yield new SpeechStart()
    yield new SpeechChunk(`heard ${message.text}`)
    yield new SpeechEnd()
  }
  override async onError(_session: Session, error: unknown) {
    this.errors.push(error)
  }
}

/** One call on the wire, with the bytes that Voqalize sends. */
function call(sessionId: string) {
  const wire = new WireSerializer()
  const waiting: Uint8Array[] = []
  let wake = (): void => {}
  const frames: Frame[] = []
  const brain = new Shop()
  const send = async (frame: Frame) => {
    waiting.push(wire.serialize(frame))
    wake()
    await rest(10)
  }
  const over = hostSession({
    send: (data: Uint8Array) => void frames.push(wire.deserialize(data)),
    async recv(): Promise<Uint8Array> {
      while (waiting.length === 0) await new Promise<void>((resolve) => { wake = resolve })
      return waiting.shift()!
    },
  }, { brain: () => brain, sessionId, identity: { agentId: 'a' }, clock: new FakeClock() })
  const said = () => frames.map((frame) => (frame.frame === 'SpeechChunkFrame' ? frame.text : '')).join('')
  return { brain, frames, send, said, over, start: () => send(new SessionStartFrame({ sessionId, turnId: 1n })) }
}

const unhandled = vi.fn()
beforeEach(() => {
  unhandled.mockClear()
  process.on('unhandledRejection', unhandled)
  process.on('uncaughtExceptionMonitor', unhandled)
})
afterEach(() => {
  process.off('unhandledRejection', unhandled)
  process.off('uncaughtExceptionMonitor', unhandled)
})

const LONG = 'a whole number beyond 2^53, which JavaScript cannot hold exactly: send long ids as text'
const NOT_FINITE = 'NaN or an infinity, which is not a number that can be used'

test.each(['set', 'lax'].flatMap((event) => [
  [event, 'a whole number above 2^53', { id: 2 ** 60, price: 1 }, `'id' is ${LONG}`] as const,
  [event, 'NaN', { id: 1, price: NaN }, `'price' is ${NOT_FINITE}`] as const,
  [event, 'an infinity', { id: 1, price: Infinity }, `'price' is ${NOT_FINITE}`] as const,
  [event, 'the other infinity', { id: 1, price: -Infinity }, `'price' is ${NOT_FINITE}`] as const,
]))('%s with %s: dropped, the call goes on and the other notices nothing', async (event, _, payload, reason) => {
  const logs = captureLogs()
  const [one, other] = [call('one'), call('other')]
  await Promise.all([one.start(), other.start()])
  const quiet = other.frames.length

  await one.send(new RTVIFrame({ type: RTVIType.UI_EVENT, id: 'e1', data: { event, payload } }))
  expect(one.brain.seen).toEqual([payload]) // It came over the wire as it is.
  expect(one.brain.got).toEqual([null])
  expect(other.frames).toHaveLength(quiet)

  // The next event and the next user message are answered as ever, in both calls.
  const good = { id: 7, price: 1.5 }
  for (const each of [one, other]) {
    await each.send(new RTVIFrame({ type: RTVIType.UI_EVENT, id: 'e2', data: { event, payload: good } }))
    await each.send(new UserMessageFrame({ turnId: 2n, text: 'hello' }))
    expect(each.brain.got.at(-1)).toEqual({ event, payload: good })
    expect(each.said()).toBe('heard hello')
    expect(each.brain.errors).toEqual([])
  }
  expect(other.brain.got).toHaveLength(1)

  await Promise.all([one, other].map((each) => each.send(new EndFrame())))
  await Promise.all([one.over, other.over])
  logs.stop()
  const troubles = logs.lines.filter((line) => line.level !== 'INFO' && line.level !== 'DEBUG')
  expect(troubles).toEqual([expect.objectContaining({
    level: 'WARNING',
    message: `app event '${event}' is dropped: ${reason}`,
    call: expect.objectContaining({ sessionId: 'one' }),
  })])
  for (const line of logs.lines) {
    expect(line.error).toBeUndefined()
    expect(line.message).not.toMatch(/1152921504606846976/)
  }
  expect(unhandled).not.toHaveBeenCalled()
})
