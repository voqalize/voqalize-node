/**
 * There and back over the relay: a start, a turn and a finalize go in, one whole piece of speech
 * comes out. Ports `e2e_cortex/test_e2e_round_trip_every_frame.py`.
 */
import { expect, test } from 'vitest'
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type Speech } from '../../src/index.ts'
import { FinalizeFrame, SessionStartFrame, UserMessageFrame } from '../../src/wire/index.ts'
import { call } from './setup.ts'

class SpeechResponder extends Brain {
  override async *onUserMessage(): AsyncGenerator<Speech, void, void> {
    yield new SpeechStart()
    yield new SpeechChunk('hello')
    yield new SpeechEnd()
  }
}

test('a turn makes the round trip', async () => {
  const { client } = await call({ brain: () => new SpeechResponder() })
  await client.send(new SessionStartFrame({ turnId: 1n, sessionId: 's1' }))
  await client.send(new UserMessageFrame({ turnId: 2n, text: 'user said hi' }))
  await client.send(new FinalizeFrame({ speechId: 1n, heardText: 'bot said hi' }))

  const frames = await client.collectUntil((got) => got.some((frame) => frame.frame === 'SpeechEndFrame'))
  expect(frames.map((frame) => frame.frame)).toEqual(['SpeechStartFrame', 'SpeechChunkFrame', 'SpeechEndFrame'])
  expect(frames[1]).toMatchObject({ text: 'hello' })
})
