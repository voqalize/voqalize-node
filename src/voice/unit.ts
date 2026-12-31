import { SpeechGuard } from './call-guard.ts'

/**
 * One answer of the model while it is written. The conversation and the queue of finalizes hold this and
 * find it by identity: two messages that have just been opened are equal in all else.
 */
export class Unit<Message> {
  /** The model's message. It is in the conversation from the moment the unit opens. */
  readonly content: Message
  /** The answer ended malformed: the call it tried to make never ran. */
  malformed = false
  /** The model made a real function call in this answer. */
  called = false
  /** The message with the results of those calls, once the first is there. */
  responses: Message | null = null
  /** Whether the conversation has it. A line that the model does not learn of is not there. */
  isRemembered = true
  /** A `SpeechStart` has gone out, and a `SpeechEnd` is owed. */
  speaking = false
  /** What the caller heard, once the finalize has come, or what went out when none will. Later words are not spoken. */
  heard: string | null = null
  readonly #guard = new SpeechGuard()

  constructor(content: Message) {
    this.content = content
  }

  /** `true`: a function call written as text, of which nothing more is spoken. `null`: not known yet. */
  get leaked(): boolean | null {
    return this.#guard.leaked
  }

  /** Every piece that was let through to be spoken, in order. */
  get said(): readonly string[] {
    return this.#guard.said
  }

  /** Takes the next text and gives what may be spoken now. */
  release(text: string): string[] {
    return this.#guard.release(text)
  }

  /** The answer is over: gives the held text that turned out to be speech. */
  settle({ malformed }: { readonly malformed: boolean }): string[] {
    this.malformed = malformed
    return this.#guard.settle({ malformed })
  }

  /** The model tried to call a tool, nothing ran, and it made no real call after it. */
  get failedCall(): boolean {
    return (this.leaked === true || this.malformed) && !this.called
  }
}
