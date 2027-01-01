/** The conversation of `OpenAIBrain`, and what a request says of it. As Python's `_portable.Turn` and `_input`. */

export interface TextPart {
  readonly type: 'text'
  text: string
  /** What OpenAI calls the message: `commentary` or `final_answer`. Left out when it did not say. */
  readonly phase?: string
}
/** A reasoning item of the API, as it came. */
export interface ReasoningPart { readonly type: 'reasoning'; readonly [field: string]: unknown }
/** Null stands for what the API did not send. */
export interface CallPart {
  readonly type: 'function_call'
  readonly call_id: string | null
  readonly name: string | null
  /** JSON text. */
  readonly arguments: string | null
}
export interface OutputPart {
  readonly type: 'function_call_output'
  readonly call_id: string | null
  /** JSON text. */
  readonly output: string
}
export type Part = TextPart | ReasoningPart | CallPart | OutputPart

export interface OpenAITurn {
  readonly role: 'user' | 'model' | 'results'
  parts: Part[]
}

/**
 * The conversation as the API takes it, made anew: a finalize may edit the turns while the request is sent.
 *
 * Text pieces in a row become one message, in its place among the calls. Its phase goes back with it: without one, a
 * line said ahead of a call can be read as a finished answer. Words of two phases are two messages.
 *
 * The API refuses reasoning that comes before nothing, so an item goes back only when something follows it in its
 * turn: the words that it led to may all have been cut.
 */
export function inputOf(turns: readonly OpenAITurn[]): object[] {
  const items: object[] = []
  for (const { role, parts } of turns) {
    if (role === 'user') {
      items.push({ role, content: (parts as TextPart[]).map(({ text }) => text).join('') })
      continue
    }
    const last = parts.findLastIndex((part) => part.type !== 'reasoning')
    let words: string[] = []
    let phase: string | undefined
    const say = (): void => {
      if (words.length > 0) items.push({ role: 'assistant', content: words.join(''), ...(phase === undefined ? {} : { phase }) })
      words = []
    }
    for (const [i, part] of parts.entries()) {
      if (part.type === 'text') {
        if (part.phase !== phase) say()
        phase = part.phase
        words.push(part.text)
        continue
      }
      say()
      if (part.type !== 'reasoning' || i < last) items.push({ ...part })
    }
    say()
  }
  return items
}
