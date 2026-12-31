import type {
  Content,
  FunctionCall,
  FunctionCallingConfigMode,
  GenerateContentConfig,
  GenerateContentParameters,
  GoogleGenAI,
  Part,
  ThinkingConfig,
  ThinkingLevel,
  ToolConfig,
} from '@google/genai'
import { pyReprValue } from '../internal/py-repr.ts'
import { isAbortError } from '../internal/safe-text.ts'
import { describe } from '../internal/turn.ts'
import { VoiceCore } from '../voice/core.ts'
import { appendMessage, toolsByName } from '../voice/internals.ts'
import { ModelChunk, type ToolChoice } from '../voice/model.ts'
import { requireText } from '../voice/require-text.ts'
import { RETRY_TEXT } from '../voice/retry-text.ts'
import type { Tool } from '../voice/tool.ts'
import { callTool, copyWalk, sendable } from './call.ts'
import { declarationOf } from './declare.ts'
import { requestError } from './errors.ts'
import { chunkOf } from './stream.ts'

/**
 * The Gemini model that `GeminiBrain` uses unless you name one. The environment variable
 * `VOQAL_GEMINI_MODEL`, read when this is imported, replaces it.
 */
export const DEFAULT_MODEL: string = process.env.VOQAL_GEMINI_MODEL ?? 'gemini-3.5-flash'

/**
 * The least thinking that the default model allows, so that it answers quickly. `GeminiBrain` uses
 * it unless you pass `thinking`.
 */
export const VOICE_THINKING: ThinkingConfig = { thinkingLevel: 'MINIMAL' as ThinkingLevel }

/** The options of `GeminiBrain`. */
export interface GeminiBrainOptions {
  /**
   * Your client: `new GoogleGenAI({ apiKey, apiVersion: 'v1beta' })`. Name the version: `v1beta` is what
   * Google's Python package uses, and so the one this brain is meant for, while the one for JavaScript uses
   * `v1` unless told otherwise. On Vertex AI leave it out.
   */
  readonly client: GoogleGenAI
  /** What the model must know and how it should behave. You can change it later. */
  readonly systemInstruction: string
  /** The model's name. `DEFAULT_MODEL` by default. */
  readonly model?: string | undefined
  /** How much the model thinks. `VOICE_THINKING` by default. Another model may need another value. */
  readonly thinking?: ThinkingConfig | undefined
  /** How many times one turn may ask the model again for a tool's result. 6 by default. */
  readonly maxToolHops?: number | undefined
  /** Whether to add each model request and tool to the record of the call. True by default. */
  readonly reportSteps?: boolean | undefined
}

/**
 * A brain that answers with a Gemini model. Write the instructions, a greeting and your tools; it
 * keeps the conversation, speaks while the model writes, and runs the tools.
 *
 * ```ts
 * class Desk extends GeminiBrain {
 *   constructor() { super({ client: new GoogleGenAI({ apiKey, apiVersion: 'v1beta' }), systemInstruction: 'You run a desk.' }) }
 *   override get tools() { return [this.openBooking] }
 *   openBooking = tool({ … })
 * }
 * ```
 */
export class GeminiBrain extends VoiceCore<Content, GenerateContentConfig> {
  override readonly provider: string = 'google'
  // Private to the language, so that no log of this object shows the key in it.
  readonly #client: GoogleGenAI
  /** The settings of every request, but for the tools. Replaced and never changed: a request may hold it. */
  #config: GenerateContentConfig

  constructor(options: GeminiBrainOptions) {
    const { client, systemInstruction, model = DEFAULT_MODEL, thinking = VOICE_THINKING, maxToolHops, reportSteps } = options
    super({ model, maxToolHops, reportSteps })
    requireText('GeminiBrain', { systemInstruction, model })
    if (typeof (client as Partial<GoogleGenAI> | null | undefined)?.models?.generateContentStream !== 'function') {
      throw new TypeError(
        `GeminiBrain needs a client, not ${describe(client)}: install the package @google/genai and give it new GoogleGenAI({ apiKey, apiVersion: 'v1beta' })`,
      )
    }
    this.#client = client
    this.#config = { systemInstruction, thinkingConfig: thinking }
  }

  /**
   * What the model must know and how it should behave. Set it in `onSessionStart` for what you only
   * know once the call has begun. It counts from the next turn.
   */
  get systemInstruction(): string {
    return this.#config.systemInstruction as string
  }

  set systemInstruction(text: string) {
    this.#config = { ...this.#config, systemInstruction: text }
  }

  /**
   * Adds any message to the conversation, such as a picture, without starting a turn. For words,
   * use `appendNote`. The role must be `user`: the model writes its own side.
   */
  appendToContext(content: Content): void {
    if (content.role !== 'user') {
      throw new RangeError(
        `append_to_context takes user content, got role=${pyReprValue(content.role)}. The model's side of a conversation is written by the model.`,
      )
    }
    appendMessage(this, content)
  }

  protected newUserTurn(text: string): Content {
    return { role: 'user', parts: [{ text }] }
  }

  protected newModelTurn(parts: unknown[]): Content {
    return { role: 'model', parts: [...parts] as Part[] }
  }

  protected newResultsTurn(): Content {
    return { role: 'user', parts: [] }
  }

  protected override retryNoteTurn(): Content {
    return { role: 'user', parts: [{ text: RETRY_TEXT }] }
  }

  protected turnParts(turn: Content): unknown[] {
    return [...(turn.parts ?? [])]
  }

  protected setTurnParts(turn: Content, parts: unknown[]): void {
    turn.parts = parts as Part[]
  }

  protected newTextPart(text: string): Part {
    return { text }
  }

  protected partText(part: Part): string {
    return part.text ?? ''
  }

  protected setPartText(part: Part, text: string): void {
    part.text = text
  }

  protected partIsThought(part: Part): boolean {
    return Boolean(part.thought)
  }

  protected partIsCall(part: Part): boolean {
    return part.functionCall != null
  }

  protected turnRequest(tools: ToolChoice | null): GenerateContentConfig {
    // Read once: it may be a getter that makes them anew.
    const own = this.tools
    toolsByName(own) // refuses what is no tool
    if (own.length === 0) return this.#config
    const functionDeclarations = own.map((tool) => {
      const declaration = declarationOf(tool)
      declared.set(declaration, tool)
      return declaration
    })
    const config: GenerateContentConfig = {
      ...this.#config,
      tools: [{ functionDeclarations }],
      // The loop that runs the tools is ours. If the package had one too, each call would run twice.
      automaticFunctionCalling: { disable: true },
    }
    if (tools === null || tools.mode === 'auto') return config
    if (tools.mode === 'none') return { ...config, toolConfig: ANSWER_NOW }
    return {
      ...config,
      toolConfig: { functionCallingConfig: { mode: mode('ANY'), allowedFunctionNames: [tools.name ?? ''] } },
    }
  }

  protected answerNowRequest(request: GenerateContentConfig): GenerateContentConfig {
    return { ...request, toolConfig: ANSWER_NOW }
  }

  protected requestTools(request: GenerateContentConfig): ReadonlyMap<string, Tool> {
    // From the request and not from `this.tools`: a `turnRequest` of yours may have taken some out.
    const found = new Map<string, Tool>()
    for (const each of request.tools ?? []) {
      const declarations = 'functionDeclarations' in each ? each.functionDeclarations : undefined
      for (const declaration of declarations ?? []) {
        const tool = declared.get(declaration)
        if (tool !== undefined) found.set(tool.name, tool)
      }
    }
    return found
  }

  protected callName(call: FunctionCall): string {
    return call.name ?? ''
  }

  protected async run(tool: Tool | undefined, call: FunctionCall, signal: AbortSignal): Promise<Part> {
    const name = this.callName(call)
    const walk = copyWalk()
    const answer = await this.invokeTool(tool, name, signal, async () => {
      const result = await callTool(tool!, call.args ?? {}, signal, this.constructor.name)
      return sendable(result, walk)
    })
    // The text of an error may quote half an emoji (D6), and is held to the limits of a result, as on OpenAI.
    const response = 'error' in answer ? { error: walk.text(answer.error) } : answer
    if (tool !== undefined) walk.report(tool.name)
    return { functionResponse: { ...(call.id != null && { id: call.id }), name, response } }
  }

  protected modelStream(
    contents: readonly Content[],
    request: GenerateContentConfig,
    signal: AbortSignal,
  ): AsyncIterable<ModelChunk> {
    // Copied now. The package waits before it writes the request, and a finalize may cut a part's words meanwhile.
    const sent = contents.map((turn): Content => ({ ...turn, ...(turn.parts != null && { parts: turn.parts.map((part) => ({ ...part })) }) }))
    return this.#stream({ model: this.model, contents: sent, config: { ...request, abortSignal: signal } }, signal)
  }

  async *#stream(request: GenerateContentParameters, signal: AbortSignal): AsyncGenerator<ModelChunk, void, void> {
    try {
      // The core waits for each step with the turn's signal, so this may hang as long as it likes.
      for await (const chunk of await this.#client.models.generateContentStream(request)) yield chunkOf(chunk)
    } catch (error) {
      throw signal.aborted && isAbortError(error) ? error : requestError(error, this.#client)
    }
  }
}

/** Which tool a declaration was made from. */
const declared = new WeakMap<object, Tool>()

/** The package's enums are values of the package, which nothing here may load. */
const mode = (name: 'ANY' | 'NONE'): FunctionCallingConfigMode => name as FunctionCallingConfigMode

/** The tools stay declared, so that the calls in the conversation still make sense, but none may be called. */
const ANSWER_NOW: ToolConfig = { functionCallingConfig: { mode: mode('NONE') } }
