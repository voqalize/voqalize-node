import type { Speech } from '../events.ts'
import { currentCall } from '../internal/context.ts'
import { handled } from '../internal/promises.ts'

/** How much a generator may yield in its cleanup, to nobody, before it is given up on. */
const CLEANUP_YIELDS = 100

/**
 * The speech that `Stage.cued` reads, stepped by hand. Python stops a turn at the place where it waits.
 * JavaScript cannot: what the model wrote may still arrive after the cut, and its cues must not go to the page.
 */
export class SpeechSource {
  readonly #speech: AsyncIterable<Speech>
  #iterator: AsyncIterator<Speech> | null = null
  /** The turn's own, for a customer's generator around `cued`: nobody calls our `return()` while that one waits. */
  #signal: AbortSignal | null = null
  #stopped = false
  #finished = false
  #closed: Promise<void> | null = null

  constructor(speech: AsyncIterable<Speech>) {
    this.#speech = speech
  }

  /** The next piece; done at the end, and when the turn was cut meanwhile. */
  async next(): Promise<IteratorResult<Speech, undefined>> {
    if (this.#iterator === null) {
      this.#signal = currentCall()?.turn?.signal ?? null
      this.#iterator = this.#speech[Symbol.asyncIterator]()
    }
    if (this.#isOver()) return { done: true, value: undefined }
    try {
      const step = await this.#iterator.next()
      if (step.done === true) this.#finished = true
      else if (!this.#isOver()) return step
      return { done: true, value: undefined }
    } catch (error) {
      this.#finished = true
      throw error
    }
  }

  #isOver(): boolean {
    return this.#stopped || this.#signal?.aborted === true
  }

  /** Nothing more is read, and the cleanup of the speech begins now, not when its next piece comes. */
  stop(): void {
    this.#stopped = true
    void this.close()
  }

  /** Settles when the cleanup of the speech is over. */
  close(): Promise<void> {
    return (this.#closed ??= handled(this.#close()))
  }

  async #close(): Promise<void> {
    const iterator = this.#iterator
    if (iterator === null || this.#finished) return
    let step = await iterator.return?.()
    // Not `return()` again: it would leave the cleanup at that `yield`.
    for (let i = 0; i < CLEANUP_YIELDS && step?.done === false; i++) step = await iterator.next()
  }
}

/** `speech`, which reads from `source`, with a `return()` that does not wait for the next piece. */
export function stoppable(speech: AsyncGenerator<Speech, void, void>, source: SpeechSource): AsyncGenerator<Speech, void, void> {
  return {
    next: () => handled(speech.next()),
    return: () => {
      source.stop()
      return handled(speech.return())
    },
    throw: (error) => {
      source.stop()
      return handled(speech.throw(error))
    },
    [Symbol.asyncIterator]() {
      return this
    },
    async [Symbol.asyncDispose]() {
      await this.return()
    },
  }
}
