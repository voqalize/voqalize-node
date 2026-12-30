/** The parts of the core that are finished in the skeleton. */
import { expect, test } from 'vitest'
import {
  Brain,
  Capability,
  ErrorCode,
  Finalize,
  RequestRejected,
  SpeechChunk,
  SpeechEnd,
  SpeechStart,
  Unsupported,
  WireError,
  type Session,
} from '../src/index.ts'
import { bindSession } from '../src/internal/brain-session.ts'
import { currentCall, runInCall } from '../src/internal/context.ts'
import { pyRepr } from '../src/internal/py-repr.ts'
import { ModelUsage, ToolChoice } from '../src/voice/index.ts'

class Quiet extends Brain {
  override onUserMessage(): void {}
}

test('a brain has no session until the call has started', () => {
  const brain = new Quiet()
  expect(() => brain.session).toThrow(/^Quiet\.session was read before the session started\./)
  const session = { id: 's' } as Session
  bindSession(brain, session)
  expect(brain.session).toBe(session)
  expect(new Quiet().greet(session)).toBeNull()
  expect(JSON.stringify(brain)).toBe('{}')
})

test('speech is told apart by its type', () => {
  expect([new SpeechStart(), new SpeechChunk('a '), new SpeechEnd()]).toMatchObject([
    { type: 'speechStart', speechId: null }, { type: 'speechChunk', text: 'a ' }, { type: 'speechEnd' },
  ])
})

test('speech was interrupted when less was heard than written', () => {
  const heard = (text: string) => new Finalize({ speechId: 1, heard: text, generated: 'one two' }).interrupted
  expect([heard('one two'), heard('one'), heard('')]).toEqual([false, true, true])
})

test('errors have their name and Python\'s message', () => {
  expect(new WireError('x')).toMatchObject({ name: 'WireError', message: 'x' })
  expect(new RequestRejected('configure', 'no such voice', ErrorCode.UNSUPPORTED_VOICE)).toMatchObject({
    name: 'RequestRejected', message: 'configure rejected: no such voice', op: 'configure', code: 'unsupported_voice',
  })
  expect(new RequestRejected('configure', 'no').code).toBeNull()
  expect(new Unsupported('cancel_speech', Capability.SPEECH_CANCEL).message).toBe(
    "cancel_speech: the Voqalize serving this session does not support it (it did not advertise 'speech_cancel'). " +
      'Check the matching session.can_* property before calling.',
  )
})

test('usage adds up, and what is not known stays unknown', () => {
  const usage = new ModelUsage({ input: 10, output: 0 }).add(new ModelUsage({ input: 5, reasoning: 2 }))
  expect(usage).toMatchObject({ input: 15, output: 0, reasoning: 2, cachedInput: null })
  expect(usage.counts()).toEqual({ input_tokens: 15, output_tokens: 0, reasoning_tokens: 2 })
  expect(ToolChoice.only('show')).toMatchObject({ mode: 'only', name: 'show' })
  expect(ToolChoice.NONE.mode).toBe('none')
})

test('the context of a call follows its promises and timers', async () => {
  const context = { sessionId: 's', agentId: null, turnId: 2, turn: null }
  const seen = runInCall(context, async () => {
    await new Promise((resolve) => setTimeout(resolve, 1))
    return currentCall()
  })
  expect(currentCall()).toBeNull()
  expect(await seen).toBe(context)
})

test.each([
  ['plain', "'plain'"], ["it's", `"it's"`], [`"it's"`, `'"it\\'s"'`], ['a\\b\n\t', "'a\\\\b\\n\\t'"],
  ['\u0000\u007f\u00a0', "'\\x00\\x7f\\xa0'"], ['\u200b', "'\\u200b'"], ['é 語 🙂', "'é 語 🙂'"],
])('pyRepr writes %j as Python does', (text, expected) => {
  expect(pyRepr(text)).toBe(expected)
})
