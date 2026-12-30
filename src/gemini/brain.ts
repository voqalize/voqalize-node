import type {
  Content,
  FunctionCall,
  GenerateContentConfig,
  GoogleGenAI,
  Part,
  ThinkingConfig,
  ThinkingLevel,
} from '@google/genai'
import { notImplemented } from '../internal/not-implemented.ts'
import { VoiceCore } from '../voice/core.ts'
import type { ModelChunk, ToolChoice } from '../voice/model.ts'
import type { Tool } from '../voice/tool.ts'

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
  /** Your client: `new GoogleGenAI({ apiKey })`. */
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
 *   constructor() { super({ client: new GoogleGenAI({ apiKey }), systemInstruction: 'You run a desk.' }) }
 *   override get tools() { return [this.openBooking] }
 *   openBooking = tool({ … })
 * }
 * ```
 */
export class GeminiBrain extends VoiceCore<Content, GenerateContentConfig> {
  override readonly provider: string = 'google'

  constructor(options: GeminiBrainOptions) {
    super({
      model: options.model ?? DEFAULT_MODEL,
      maxToolHops: options.maxToolHops,
      reportSteps: options.reportSteps,
    })
    notImplemented('GeminiBrain', 2)
  }

  /**
   * What the model must know and how it should behave. Set it in `onSessionStart` for what you only
   * know once the call has begun. It counts from the next turn.
   */
  get systemInstruction(): string {
    return notImplemented('GeminiBrain.systemInstruction', 2)
  }

  set systemInstruction(_text: string) {
    notImplemented('GeminiBrain.systemInstruction', 2)
  }

  /**
   * Adds any message to the conversation, such as a picture, without starting a turn. For words,
   * use `appendNote`.
   */
  appendToContext(_content: Content): void {
    notImplemented('GeminiBrain.appendToContext', 2)
  }

  protected newUserTurn(_text: string): Content {
    return notImplemented('GeminiBrain.newUserTurn', 2)
  }

  protected newModelTurn(_parts: unknown[]): Content {
    return notImplemented('GeminiBrain.newModelTurn', 2)
  }

  protected newResultsTurn(): Content {
    return notImplemented('GeminiBrain.newResultsTurn', 2)
  }

  protected override retryNoteTurn(): Content {
    return notImplemented('GeminiBrain.retryNoteTurn', 2)
  }

  protected turnParts(_turn: Content): unknown[] {
    return notImplemented('GeminiBrain.turnParts', 2)
  }

  protected setTurnParts(_turn: Content, _parts: unknown[]): void {
    notImplemented('GeminiBrain.setTurnParts', 2)
  }

  protected newTextPart(_text: string): Part {
    return notImplemented('GeminiBrain.newTextPart', 2)
  }

  protected partText(_part: Part): string {
    return notImplemented('GeminiBrain.partText', 2)
  }

  protected setPartText(_part: Part, _text: string): void {
    notImplemented('GeminiBrain.setPartText', 2)
  }

  protected partIsThought(_part: Part): boolean {
    return notImplemented('GeminiBrain.partIsThought', 2)
  }

  protected partIsCall(_part: Part): boolean {
    return notImplemented('GeminiBrain.partIsCall', 2)
  }

  protected turnRequest(_tools: ToolChoice | null): GenerateContentConfig {
    return notImplemented('GeminiBrain.turnRequest', 2)
  }

  protected answerNowRequest(_request: GenerateContentConfig): GenerateContentConfig {
    return notImplemented('GeminiBrain.answerNowRequest', 2)
  }

  protected requestTools(_request: GenerateContentConfig): ReadonlyMap<string, Tool> {
    return notImplemented('GeminiBrain.requestTools', 2)
  }

  protected callName(_call: FunctionCall): string {
    return notImplemented('GeminiBrain.callName', 2)
  }

  protected run(_tool: Tool | undefined, _call: FunctionCall, _signal: AbortSignal): Promise<Part> {
    return notImplemented('GeminiBrain.run', 2)
  }

  protected modelStream(
    _contents: readonly Content[],
    _request: GenerateContentConfig,
    _signal: AbortSignal,
  ): AsyncIterable<ModelChunk> {
    return notImplemented('GeminiBrain.modelStream', 2)
  }
}
