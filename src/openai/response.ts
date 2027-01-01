/** Which words of one response are spoken. As Python's `_Response`. */
import { log } from '../internal/logger.ts'
import { isPySpace, pyStrip } from '../internal/py-space.ts'
import { ModelChunk, ModelPart } from '../voice/model.ts'
import type { TextPart } from './turn.ts'

/**
 * A response can hold more than one message, and OpenAI labels each with a phase: `commentary` on the way to the
 * answer, `final_answer` for the answer. `gpt-6-luna` often writes its answer as both, in the same words or nearly,
 * and a caller who is read every message hears it twice. So commentary is spoken only when no other message follows
 * it in the response.
 *
 * That is known at the first word of the next message or when the response ends, so commentary waits until then, and
 * the calls after it wait with it: a line said ahead of a call goes out ahead of it. The wait is short, because a
 * call is written in a tenth of a second or so. An answer never waits, and neither does a message with no label, from
 * a model or a server that gives none.
 */
export class SpokenResponse {
  /** By the index of the message in the response. */
  readonly #phases = new Map<number, string | null>()
  /** Commentary that nobody has heard, and everything that came after it. */
  #held: ModelChunk[] = []
  /** The message whose commentary is held. */
  #holding: number | null = null
  /** The last message that was spoken. */
  #spoken: number | null = null

  opened(index: number, phase: string | null): void {
    this.#phases.set(index, phase)
  }

  /** What to pass on, now that this text has come for a message. */
  text(index: number, delta: string): ModelChunk[] {
    const phase = this.#phases.get(index) ?? null
    if (delta === '' || (phase === 'commentary' && this.#spoken !== null)) return []
    let out: ModelChunk[] = []
    if (this.#holding !== null && this.#holding !== index) {
      // A message with no words in it replaces nothing.
      if (pyStrip(delta) === '') return []
      log.debug('openai: left out commentary; another message followed it')
      out = this.ended().filter(({ parts }) => parts[0]?.kind !== 'text')
    }
    if (phase === 'commentary') {
      this.#holding = index
      this.#held.push(textChunk(delta, phase))
      return out
    }
    // Two messages arrive with nothing between them, and are one speech.
    const isNext = this.#spoken !== null && this.#spoken !== index
    this.#spoken = index
    return [...out, textChunk(isNext && !isPySpace(delta[0]!) ? ` ${delta}` : delta, phase)]
  }

  /** What to pass on, now that a call or a reasoning item has come. */
  other(chunk: ModelChunk): ModelChunk[] {
    if (this.#holding === null) return [chunk]
    this.#held.push(chunk)
    return []
  }

  /** What was still held when the response ended. */
  ended(): ModelChunk[] {
    const held = this.#held
    this.#held = []
    this.#holding = null
    return held
  }
}

function textChunk(text: string, phase: string | null): ModelChunk {
  const raw: TextPart = { type: 'text', text, ...(phase === null ? {} : { phase }) }
  return new ModelChunk({ parts: [new ModelPart({ kind: 'text', raw, text })] })
}
