/** Gemini, scripted: a client that plays one answer per request, and `test_gemini_turn.py`'s brain on it. */
import type { Content, FinishReason, GenerateContentConfig, GenerateContentParameters, GenerateContentResponse, GoogleGenAI, Part } from '@google/genai'
import { z } from 'zod'
import { GeminiBrain, tool, type GeminiBrainOptions, type Tool } from '../../src/gemini/index.ts'
import type { Session } from '../../src/index.ts'
import type { Clock } from '../../src/internal/clock.ts'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import { historyOf, setVoiceClock } from '../../src/voice/internals.ts'
import { drain, quietSession, startTurn } from './voice-model.ts'

/** What the package gives, without the methods of its class. */
export type Chunk = Pick<GenerateContentResponse, 'candidates' | 'usageMetadata'>
/** A step of an answer: a chunk, a wait, or a failure. */
export type Step = Chunk | Promise<unknown> | Error

export const chunk = (parts: Part[], finish?: string): Chunk =>
  ({ candidates: [{ content: { role: 'model', parts }, ...(finish !== undefined && { finishReason: finish as FinishReason }) }] })
export const done = (usageMetadata?: object): Chunk => ({ ...chunk([], 'STOP'), ...(usageMetadata && { usageMetadata }) })
/** One answer that speaks, a chunk for each text. */
export const text = (...texts: string[]): Chunk[] => [...texts.map((each) => chunk([{ text: each }])), done()]
export const call = (name: string, args: Record<string, unknown> = {}): Part => ({ functionCall: { name, args } })
/** One answer that only calls tools. */
export const calls = (...names: string[]): Chunk[] => [chunk(names.map((name) => call(name, name === 'show' ? { args: { name: 'glucose' } } : {}))), done()]

export class ScriptedGemini {
  /** What each request carried, copied when it was made. */
  readonly requests: Content[][] = []
  readonly configs: GenerateContentConfig[] = []
  /** What the model handed over, and what a test adds between. */
  readonly log: string[] = []
  readonly client: GoogleGenAI
  readonly #answers: (readonly Step[])[]

  constructor(answers: readonly (readonly Step[])[]) {
    this.#answers = [...answers]
    const generateContentStream = (params: GenerateContentParameters) => Promise.resolve(this.#stream(params))
    this.client = { models: { generateContentStream } } as unknown as GoogleGenAI
  }

  /** May each request call a tool? */
  get mayCall(): boolean[] {
    return this.configs.map((config) => config.toolConfig?.functionCallingConfig?.mode !== 'NONE' as never)
  }

  async *#stream({ contents, config = {} }: GenerateContentParameters): AsyncGenerator<GenerateContentResponse> {
    this.requests.push(structuredClone(contents) as Content[])
    this.configs.push(config)
    const mayCall = this.mayCall.at(-1)!
    for (const step of this.#answers.shift() ?? []) {
      if (step instanceof Error) throw step
      if (step instanceof Promise) {
        await step
        continue
      }
      const given = structuredClone(step)
      for (const { content } of given.candidates ?? []) {
        this.log.push(`model:${(content?.parts ?? []).map((part) => part.text ?? '').join('')}`)
        // The answer of a model that may call nothing.
        if (content?.parts && !mayCall) content.parts = content.parts.filter((part) => !part.functionCall)
      }
      yield given as GenerateContentResponse
    }
  }
}

export class GeminiCoach extends GeminiBrain {
  readonly scripted: ScriptedGemini
  readonly ran: string[] = []
  gate: PromiseLike<unknown> = Promise.resolve()

  constructor(answers: readonly (readonly Step[])[], options: Partial<GeminiBrainOptions> & { clock?: Clock } = {}) {
    const model = new ScriptedGemini(answers)
    super({ client: model.client, systemInstruction: 'be brief', ...options })
    this.scripted = model
    setVoiceClock(this, options.clock ?? new FakeClock())
  }

  override get tools(): readonly Tool[] {
    return [this.show, this.ping, this.boom, this.lookup, this.slow]
  }

  readonly show = tool({
    name: 'show', description: 'Put a section of the screen in front of the caller.',
    input: z.object({ name: z.enum(['glucose', 'meals']).describe('Section to show.') }),
    run: ({ name }) => (this.ran.push(`show:${name}`), 'shown'),
  })
  readonly ping = tool({ name: 'ping', description: 'Say hello to nothing in particular.', run: () => this.onPing() })
  readonly boom = tool({ name: 'boom', description: 'Fail.', run: () => { throw new RangeError('kaboom') } })
  readonly lookup = tool({ name: 'lookup', description: 'Read a number.', needsResultNow: true, run: () => (this.ran.push('lookup'), 42) })
  readonly slow = tool({ name: 'slow', description: 'Take a while.', run: async () => (await this.gate, this.ran.push('slow'), 'done') })

  onPing(): string {
    this.ran.push('ping')
    return 'pong'
  }
  /** The request of a turn without a choice of tools. */
  request(): GenerateContentConfig {
    return this.turnRequest(null)
  }
}

/** The conversation, a line per message. */
export const history = (brain: GeminiBrain): string[] => contents(brain).map(({ role, parts }) => `${role}: ${(parts ?? []).map(shownPart).join('|')}`)
export const contents = (brain: GeminiBrain): Content[] => historyOf(brain) as Content[]
const shownPart = (part: Part): string =>
  part.functionCall ? `call:${part.functionCall.name}` : part.functionResponse ? `resp:${part.functionResponse.name}` : (part.text ?? '?')

const HELLO = { text: 'hello', language: '' }
export const ask = (brain: GeminiBrain, session: Session = quietSession): Promise<string[]> =>
  drain(brain.onUserMessage(session, HELLO, null as never))
/** The same as the adapter runs it: it can be cut. */
export const askInTurn = (brain: GeminiBrain, session: Session = quietSession) => startTurn((turn) => brain.onUserMessage(session, HELLO, turn))
