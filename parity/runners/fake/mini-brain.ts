/**
 * A very small ready-made brain for both engines: just enough to answer, call tools and keep the
 * conversation. It proves the runner and the scripted clients of layer 5 while `src/voice` holds only
 * stubs, and later without them. It is no model for the real one: it has no guard, no cut of what was
 * heard, no retries and no limits on hops.
 */
import type { GenerateContentParameters } from '@google/genai'
import { z } from 'zod'
import { DEFAULT_MODEL } from '../../../src/gemini/brain.ts'
import type { Engine } from '../scripted/models.ts'
import { loadSdk, type BrainSdk, type Session, type Speech, type Turn, type UserMessage } from '../scripted/sdk.ts'

type Part = Record<string, unknown>
interface Entry { role: string; parts: Part[] }
interface MiniTool {
  name: string
  description: string
  input?: z.ZodType
  output?: z.ZodType
  needsResultNow?: boolean
  run(args: unknown, turn: { signal: AbortSignal }): Promise<unknown>
}
interface Options { client: unknown; systemInstruction: string; model?: string }

/** Mistakes that a brain can make, for the tests of the runner. */
export interface Faults {
  /** Gives its request no signal. */
  readonly noSignal?: boolean
  /** Has no session for its tools. */
  readonly noSession?: boolean
  /** Reads no further after a call, and does not abort the request. */
  readonly leavesEarly?: boolean
}

export async function miniSdk(faults: Faults = {}): Promise<BrainSdk> {
  const sdk = await loadSdk()

  abstract class Mini extends sdk.Brain {
    history: Entry[] = []
    systemInstruction: string
    protected readonly client: unknown
    protected readonly modelName: string
    protected signal!: AbortSignal

    constructor(options: Options) {
      super()
      this.systemInstruction = options.systemInstruction
      this.client = options.client
      this.modelName = options.model ?? DEFAULT_MODEL
    }

    get tools(): MiniTool[] { return [] }
    override get session(): Session {
      if (faults.noSession === true) throw new Error('there is none')
      return super.session
    }
    turnParts(turn: Entry): Part[] { return [...turn.parts] }
    appendNote(text: string): void { this.history.push(this.user(text)) }

    override async *onUserMessage(session: Session, msg: UserMessage, turn: Turn): AsyncGenerator<Speech, void, void> {
      this.appendNote(msg.text)
      this.signal = turn.signal
      yield* this.respond(session)
    }

    async *respond(session: Session): AsyncGenerator<Speech, void, void> {
      const tools = this.tools
      const step = (kind: string, name: string, more: object = {}): void => session.reportStep({ kind, name, durationMs: 0, ...more })
      for (let again = true; again;) {
        again = false
        const stop = new AbortController()
        const signal = faults.noSignal === true ? undefined : AbortSignal.any([this.signal, stop.signal])
        const said: Entry = { role: 'model', parts: [] }
        const results: Entry = this.results()
        let speaking = false
        let first = false
        try {
          for await (const part of this.stream(tools, signal)) {
            if (this.signal.aborted) return
            const text = this.text(part)
            const call = this.call(part)
            first ||= text !== '' || call !== null
            if (text !== '') {
              if (!speaking) {
                speaking = true
                if (!this.history.includes(said)) this.history.push(said)
                yield new sdk.SpeechStart()
              }
              yield new sdk.SpeechChunk(text)
              if (this.signal.aborted) return
            }
            said.parts.push(part)
            if (call === null) continue
            if (!this.history.includes(said)) this.history.push(said)
            const tool = tools.find((t) => t.name === call.name)
            let got: object
            try {
              got = { result: await tool!.run(call.args, { signal: this.signal }) }
            } catch (error) {
              got = { error: (error as Error).message }
            }
            if (this.signal.aborted) return
            results.parts.push(this.result(part, got))
            if (!this.history.includes(results)) this.history.push(results)
            step('tool', call.name)
            again ||= tool?.needsResultNow === true
            if (faults.leavesEarly === true) break
          }
        } finally {
          if (faults.leavesEarly !== true) stop.abort()
        }
        if (speaking) yield new sdk.SpeechEnd()
        step('model', this.modelName, { provider: this.provider, ...(first && { firstOutputMs: 0 }) })
      }
    }

    protected abstract readonly provider: string
    protected abstract user(text: string): Entry
    protected abstract results(): Entry
    protected abstract stream(tools: MiniTool[], signal: AbortSignal | undefined): AsyncIterable<Part>
    protected abstract text(part: Part): string
    protected abstract call(part: Part): { name: string; args: unknown } | null
    protected abstract result(call: Part, got: object): Part
  }

  const schema = (type: z.ZodType): object => {
    const { $schema: _, ...rest } = z.toJSONSchema(type, { io: 'input' })
    return rest
  }

  /** Python's name for the class of the arguments, which only Gemini is sent. */
  const withoutTitle = ({ title: _, ...rest }: { title?: unknown }): object => rest

  class GeminiMini extends Mini {
    readonly provider = 'google'
    user(text: string): Entry { return { role: 'user', parts: [{ text }] } }
    results(): Entry { return { role: 'user', parts: [] } }
    text(part: Part): string { return part['thought'] === true ? '' : ((part['text'] as string | undefined) ?? '') }
    call(part: Part): { name: string; args: unknown } | null {
      const call = part['functionCall'] as { name: string; args: { args?: unknown } } | undefined
      return call === undefined ? null : { name: call.name, args: call.args.args ?? {} }
    }
    result(part: Part, response: object): Part {
      const { id, name } = part['functionCall'] as { id: string; name: string }
      return { functionResponse: { id, name, response } }
    }
    async *stream(tools: MiniTool[], abortSignal: AbortSignal | undefined): AsyncGenerator<Part> {
      const { models } = this.client as { models: { generateContentStream(p: GenerateContentParameters): Promise<AsyncIterable<{ candidates?: { content?: { parts?: Part[] } }[] }>> } }
      const functionDeclarations = tools.map((tool) => ({
        name: tool.name, description: tool.description,
        ...(tool.input !== undefined && { parametersJsonSchema: { type: 'object', properties: { args: schema(tool.input) }, required: ['args'] }, responseJsonSchema: schema(tool.output!) }),
      }))
      const stream = await models.generateContentStream({
        model: this.modelName, contents: this.history,
        config: { systemInstruction: this.systemInstruction, tools: [{ functionDeclarations }], thinkingConfig: { thinkingLevel: 'MINIMAL' as never }, ...(abortSignal && { abortSignal }) },
      })
      for await (const chunk of stream) yield* chunk.candidates?.[0]?.content?.parts ?? []
    }
  }

  class OpenAIMini extends Mini {
    readonly provider = 'openai'
    user(text: string): Entry { return { role: 'user', parts: [{ type: 'text', text }] } }
    results(): Entry { return { role: 'results', parts: [] } }
    text(part: Part): string { return part['type'] === 'text' ? (part['text'] as string) : '' }
    call(part: Part): { name: string; args: unknown } | null {
      return part['type'] === 'function_call' ? { name: part['name'] as string, args: JSON.parse(part['arguments'] as string) } : null
    }
    result(call: Part, got: object): Part {
      return { type: 'function_call_output', call_id: call['call_id'], output: JSON.stringify(got) }
    }
    async *stream(tools: MiniTool[], signal: AbortSignal | undefined): AsyncGenerator<Part> {
      const { responses } = this.client as { responses: { create(body: object, options: object): Promise<AsyncIterable<{ type: string; delta?: string; item?: Part }>> } }
      const input = this.history.flatMap(({ role, parts }) => {
        const words = parts.map((p) => p['text'] ?? '').join('')
        const message = words === '' ? [] : [{ role: role === 'model' ? 'assistant' : 'user', content: words }]
        return [...message, ...parts.filter((p) => p['type'] !== 'text')]
      })
      const stream = await responses.create({
        model: this.modelName, input, instructions: this.systemInstruction, store: false, stream: true, tool_choice: 'auto',
        tools: tools.map((tool) => ({
          type: 'function', name: tool.name, description: tool.description, strict: false,
          parameters: tool.input === undefined ? { type: 'object', properties: {}, additionalProperties: false } : withoutTitle(schema(tool.input)),
        })),
      }, { signal })
      for await (const event of stream) {
        if (event.type === 'response.output_text.delta') yield { type: 'text', text: event.delta }
        if (event.type === 'response.output_item.done') {
          const { id: _, status: __, ...item } = event.item!
          yield item
        }
      }
    }
  }

  return {
    source: 'the small brain', runSession: sdk.runSession, silence: sdk.silence,
    // Only the names that the runner uses are here.
    GeminiBrain: GeminiMini as unknown as BrainSdk['GeminiBrain'],
    OpenAIBrain: OpenAIMini as unknown as BrainSdk['OpenAIBrain'],
    tool: ((options: MiniTool) => options) as unknown as BrainSdk['tool'],
    ToolChoice: {} as BrainSdk['ToolChoice'],
    historyOf: (brain) => (brain as unknown as Mini).history,
    setVoiceClock: () => {},
  }
}

export type { Engine }
