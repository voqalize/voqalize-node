/**
 * An interruption cuts the turn that is speaking. Nothing more of it crosses the wire, and the
 * interruption is not echoed: Voqalize sent it, so it knows.
 * Ports `e2e_cortex/test_e2e_interruption_cancels_in_flight.py`.
 */
import { expect, test } from 'vitest'
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type Session, type Speech, type Turn, type UserMessage } from '../../src/index.ts'
import { InterruptionFrame, SessionStartFrame, UserMessageFrame } from '../../src/wire/index.ts'
import { quiet, until } from '../support/net.ts'
import { call } from './setup.ts'

test('an interruption cancels what is in flight', async () => {
  const timeline: string[] = []
  class StreamingResponder extends Brain {
    override async *onUserMessage(_: Session, msg: UserMessage, turn: Turn): AsyncGenerator<Speech, void, void> {
      timeline.push(`start:${msg.text}`)
      yield new SpeechStart()
      yield new SpeechChunk('chunk-1')
      try {
        await turn.race(new Promise(() => {})) // until it is cut
      } catch (error) {
        timeline.push(`cancelled:${msg.text}`)
        throw error
      }
      yield new SpeechEnd()
    }
  }
  const { client } = await call({ brain: () => new StreamingResponder() })
  await client.send(new SessionStartFrame({ turnId: 1n, sessionId: 's1' }))
  await client.send(new UserMessageFrame({ turnId: 2n, text: 'say hi' }))
  expect(await client.textContaining('chunk')).toBe('chunk-1')

  await client.send(new InterruptionFrame({ throughTurn: 2n }))
  await until(() => timeline.includes('cancelled:say hi'))

  const more: string[] = []
  void client.collectUntil((frames) => {
    more.splice(0, Infinity, ...frames.map((frame) => frame.frame))
    return false
  }).catch(() => {}) // ends when the test closes the wire
  await quiet()
  expect(more).toEqual([])
  expect(timeline).toEqual(['start:say hi', 'cancelled:say hi'])
})
