import type { OpenAI } from 'openai'
import { notImplemented } from '../internal/not-implemented.ts'
import { VoiceCore } from '../voice/core.ts'
import type { ModelChunk, ToolChoice } from '../voice/model.ts'
import type { Tool } from '../voice/tool.ts'

/** The options of `OpenAIBrain`. */
export interface OpenAIBrainOptions {
  /** Your client: `new OpenAI()`. Give it a `baseURL` to use another server. */
  readonly client: OpenAI
  /** What the model must know and how it should behave. You can change it later. */
  readonly systemInstruction: string
  /** The model's name. */
  readonly model: string
  /** How much the model reasons, such as `'low'`. Left out, or null, it is the model's default. */
  readonly reasoning?: string | null | undefined
  /** More settings for every request, as `responses.create` takes them, such as `service_tier`. */
  readonly options?: Readonly<Record<string, unknown>> | undefined
  /** How many times one turn may ask the model again for a tool's result. 6 by default. */
  readonly maxToolHops?: number | undefined
  /** Whether to add each model request and tool to the record of the call. True by default. */
  readonly reportSteps?: boolean | undefined
}

/**
 * A brain that answers with an OpenAI model. Write the instructions, a greeting and your tools; it
 * keeps the conversation, speaks while the model writes, and runs the tools.
 *
 * ```ts
 * class Coach extends OpenAIBrain {
 *   constructor() { super({ client: new OpenAI(), model: MODEL, systemInstruction: 'You are a coach.' }) }
 *   override get tools() { return [this.show] }
 *   show = tool({ … })
 * }
 * ```
 *
 * The messages, settings and parts that its protected methods take are its own business and may
 * change: they are typed as `object`. To shape requests yourself, extend `VoiceCore`.
 */
export class OpenAIBrain extends VoiceCore<object, object> {
  override readonly provider: string = 'openai'

  constructor(options: OpenAIBrainOptions) {
    super({ model: options.model, maxToolHops: options.maxToolHops, reportSteps: options.reportSteps })
    notImplemented('OpenAIBrain', 2)
  }

  /**
   * What the model must know and how it should behave. Set it in `onSessionStart` for what you only
   * know once the call has begun. It counts from the next request.
   */
  get systemInstruction(): string {
    return notImplemented('OpenAIBrain.systemInstruction', 2)
  }

  set systemInstruction(_text: string) {
    notImplemented('OpenAIBrain.systemInstruction', 2)
  }

  protected newUserTurn(_text: string): object {
    return notImplemented('OpenAIBrain.newUserTurn', 2)
  }

  protected newModelTurn(_parts: unknown[]): object {
    return notImplemented('OpenAIBrain.newModelTurn', 2)
  }

  protected newResultsTurn(): object {
    return notImplemented('OpenAIBrain.newResultsTurn', 2)
  }

  protected turnParts(_turn: object): unknown[] {
    return notImplemented('OpenAIBrain.turnParts', 2)
  }

  protected setTurnParts(_turn: object, _parts: unknown[]): void {
    notImplemented('OpenAIBrain.setTurnParts', 2)
  }

  protected newTextPart(_text: string): object {
    return notImplemented('OpenAIBrain.newTextPart', 2)
  }

  protected partText(_part: object): string {
    return notImplemented('OpenAIBrain.partText', 2)
  }

  protected setPartText(_part: object, _text: string): void {
    notImplemented('OpenAIBrain.setPartText', 2)
  }

  protected partIsThought(_part: object): boolean {
    return notImplemented('OpenAIBrain.partIsThought', 2)
  }

  protected partIsCall(_part: object): boolean {
    return notImplemented('OpenAIBrain.partIsCall', 2)
  }

  protected turnRequest(_tools: ToolChoice | null): object {
    return notImplemented('OpenAIBrain.turnRequest', 2)
  }

  protected answerNowRequest(_request: object): object {
    return notImplemented('OpenAIBrain.answerNowRequest', 2)
  }

  protected requestTools(_request: object): ReadonlyMap<string, Tool> {
    return notImplemented('OpenAIBrain.requestTools', 2)
  }

  protected callName(_call: object): string {
    return notImplemented('OpenAIBrain.callName', 2)
  }

  protected run(_tool: Tool | undefined, _call: object, _signal: AbortSignal): Promise<object> {
    return notImplemented('OpenAIBrain.run', 2)
  }

  protected modelStream(
    _contents: readonly object[],
    _request: object,
    _signal: AbortSignal,
  ): AsyncIterable<ModelChunk> {
    return notImplemented('OpenAIBrain.modelStream', 2)
  }
}
