/** A brain of one's own, from the callbacks up. */
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type Session, type Turn, type UserMessage } from '../../src/index.ts'

export class Concierge extends Brain {
  declare llm: (text: string, options: { signal: AbortSignal }) => AsyncIterable<string>

  override greet() { return 'Hi! What can I do for you?' }

  override async *onUserMessage(session: Session, msg: UserMessage, { signal }: Turn) {
    const start = new SpeechStart()
    yield start                                // start.speechId is set when this line resumes
    for await (const text of this.llm(msg.text, { signal })) yield new SpeechChunk(text)
    yield new SpeechEnd()
  }
}

/** A callback that does not speak may be a plain async method, also one that says nothing at all. */
export class Silent extends Brain {
  override async onUserMessage(session: Session, _msg: UserMessage, turn: Turn) {
    await turn.race(fetch('https://example.com', { signal: turn.signal }))
    session.end('done')
  }
  override onUserIdle() {}
}
