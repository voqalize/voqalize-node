/** Port of `direct/test_session_end.py`: the brain ends the call, after what it said before. */
import { expect, test } from 'vitest'
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type Session, type UserMessage } from '../../src/index.ts'
import type { Frame } from '../../src/wire/frames.ts'
import { names, textOf } from '../support/adapter.ts'
import { FakeVoqalize } from '../support/voqalize.ts'

/** Greets, then says goodbye and ends the session. */
class GoodbyeBrain extends Brain {
  readonly #ends: number
  constructor(ends = 1) {
    super()
    this.#ends = ends
  }
  override async greet(_session: Session) {
    return 'Hello!'
  }
  override async *onUserMessage(session: Session, _msg: UserMessage) {
    yield new SpeechStart()
    yield new SpeechChunk('Goodbye!')
    yield new SpeechEnd()
    for (let i = 0; i < this.#ends; i++) session.end('user_said_bye')
  }
}

async function run(brain: Brain): Promise<readonly Frame[]> {
  const voqalize = new FakeVoqalize(brain)
  await voqalize.startSession()
  expect(textOf(voqalize.log)).toBe('Hello!')
  await voqalize.userSays('bye')
  return voqalize.log
}

test('the end goes out after the goodbye', async () => {
  const log = await run(new GoodbyeBrain())
  expect(textOf(log)).toBe('Hello!Goodbye!')
  expect(names(log).slice(-4)).toEqual(['SpeechStartFrame', 'SpeechChunkFrame', 'SpeechEndFrame', 'EndFrame'])
})

test('a second end sends nothing', async () => {
  expect(names(await run(new GoodbyeBrain(2))).filter((name) => name === 'EndFrame')).toHaveLength(1)
})
