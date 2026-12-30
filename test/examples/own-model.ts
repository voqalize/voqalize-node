/**
 * A connection to a model that the SDK does not know, written with public names only. It shows that
 * `VoiceCore` lacks nothing that one needs. The model's library is made up.
 */
import {
  ModelChunk,
  ModelPart,
  ModelUsage,
  VoiceCore,
  type Tool,
  type ToolChoice,
} from '../../src/voice/index.ts'

// ─── The model's own library ──────────────────────────────────────────────────

interface TextPart { type: 'text'; text: string }
interface ThoughtPart { type: 'thought'; text: string }
interface CallPart { type: 'call'; id: string; name: string; arguments: string }
interface ResultPart { type: 'result'; id: string; value: unknown }
type Part = TextPart | ThoughtPart | CallPart | ResultPart

interface Message { role: 'user' | 'assistant' | 'tool'; parts: Part[] }
interface Settings {
  model: string
  instructions: string
  tools: { name: string; description: string; schema: object }[]
  choice: 'auto' | 'none' | { name: string }
}
interface Reply { part?: Part; done?: 'stop' | 'broken_call'; tokens?: { in: number; out: number } }

interface OtherModel {
  stream(messages: readonly Message[], settings: Settings, signal: AbortSignal): AsyncIterable<Reply>
}

// ─── The connection ───────────────────────────────────────────────────────────

interface Request { settings: Settings; tools: ReadonlyMap<string, Tool> }

export class OtherModelBrain extends VoiceCore<Message, Request> {
  override readonly provider = 'other'
  readonly #client: OtherModel
  readonly #instructions: string

  constructor(client: OtherModel, instructions: string) {
    super({ model: 'other-1', maxToolHops: 3 })
    this.#client = client
    this.#instructions = instructions
  }

  protected newUserTurn(text: string): Message {
    return { role: 'user', parts: [{ type: 'text', text }] }
  }
  protected newModelTurn(parts: Part[]): Message {
    return { role: 'assistant', parts }
  }
  protected newResultsTurn(): Message {
    return { role: 'tool', parts: [] }
  }
  protected turnParts(turn: Message): Part[] {
    return [...turn.parts]
  }
  protected setTurnParts(turn: Message, parts: Part[]): void {
    turn.parts = parts
  }

  protected newTextPart(text: string): Part {
    return { type: 'text', text }
  }
  protected partText(part: Part): string {
    return part.type === 'text' ? part.text : ''
  }
  protected setPartText(part: TextPart, text: string): void {
    part.text = text
  }
  protected partIsThought(part: Part): boolean {
    return part.type === 'thought'
  }
  protected partIsCall(part: Part): boolean {
    return part.type === 'call'
  }

  protected turnRequest(choice: ToolChoice | null): Request {
    const tools = new Map(this.tools.map((tool) => [tool.name, tool]))
    return {
      tools,
      settings: {
        model: this.model,
        instructions: this.#instructions,
        tools: [...tools.values()].map(({ name, description, parameters }) => ({ name, description, schema: parameters })),
        choice: choice?.mode === 'only' ? { name: choice.name! } : (choice?.mode ?? 'auto'),
      },
    }
  }
  protected answerNowRequest(request: Request): Request {
    return { ...request, settings: { ...request.settings, choice: 'none' } }
  }
  protected requestTools(request: Request): ReadonlyMap<string, Tool> {
    return request.tools
  }

  protected callName(call: CallPart): string {
    return call.name
  }
  protected async run(tool: Tool | undefined, call: CallPart, signal: AbortSignal): Promise<Part> {
    const value = await this.invokeTool(tool, call.name, signal, async () =>
      tool?.call(JSON.parse(call.arguments) as Record<string, unknown>, { signal }))
    return { type: 'result', id: call.id, value }
  }

  protected async *modelStream(contents: readonly Message[], request: Request, signal: AbortSignal) {
    for await (const { part, done, tokens } of this.#client.stream(contents, request.settings, signal)) {
      yield new ModelChunk({
        parts: part === undefined ? [] : [this.#read(part)],
        finished: done !== undefined,
        malformed: done === 'broken_call',
        usage: tokens === undefined ? null : new ModelUsage({ input: tokens.in, output: tokens.out }),
      })
    }
  }

  #read(part: Part): ModelPart {
    switch (part.type) {
      case 'text': return new ModelPart({ kind: 'text', raw: part, text: part.text })
      case 'thought': return new ModelPart({ kind: 'thought', raw: part })
      case 'call': return new ModelPart({ kind: 'call', raw: part, call: part })
      default: return new ModelPart({ kind: 'other', raw: part })
    }
  }
}
