import type { OpenAI } from 'openai'
import { handled } from '../internal/promises.ts'
import { pyStr } from '../internal/py-repr.ts'
import { describe } from '../internal/turn.ts'
import { VoiceCore } from '../voice/core.ts'
import { type ModelChunk, ToolChoice } from '../voice/model.ts'
import { limitQuiet } from '../voice/quiet-stream.ts'
import { requireText } from '../voice/require-text.ts'
import { stateOf } from '../voice/state.ts'
import type { Tool } from '../voice/tool.ts'
import { readArguments } from './arguments.ts'
import { textWalk, writeOutput } from './output.ts'
import { bodyOf, requestFor, type TurnRequest } from './request.ts'
import { SpokenResponse } from './response.ts'
import { BrokenError, chunksOf, isFinal, QuietError, requestError } from './stream.ts'
import type { CallPart, OpenAITurn, OutputPart, Part } from './turn.ts'

/** The options of `OpenAIBrain`. */
export interface OpenAIBrainOptions {
  /**
   * Your client: `new OpenAI()`. Give it a `baseURL` to use another server. Its `timeout`, 10 minutes by default,
   * limits the wait for the answer to begin and then the wait for each next event.
   */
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

  // Private to the language, so that no log of this object shows the key in it.
  readonly #client: OpenAI
  #systemInstruction: string
  readonly #reasoning: string | null
  readonly #options: Readonly<Record<string, unknown>>

  constructor(options: OpenAIBrainOptions) {
    super({ model: options.model, maxToolHops: options.maxToolHops, reportSteps: options.reportSteps })
    requireText('OpenAIBrain', { model: options.model, systemInstruction: options.systemInstruction })
    const client = options.client as Partial<OpenAI> | null | undefined
    if (typeof client?.responses?.create !== 'function') {
      throw new TypeError(`OpenAIBrain needs a client, not ${describe(client)}: install the package openai and give it new OpenAI({ apiKey })`)
    }
    this.#client = options.client
    this.#systemInstruction = options.systemInstruction
    this.#reasoning = options.reasoning ?? null
    // One that is undefined was not given: it must not take the place of a setting of ours, such as `store`.
    this.#options = Object.fromEntries(Object.entries(options.options ?? {}).filter(([, value]) => value !== undefined))
  }

  /**
   * What the model must know and how it should behave. Set it in `onSessionStart` for what you only
   * know once the call has begun. It counts from the next request.
   */
  get systemInstruction(): string {
    return this.#systemInstruction
  }

  set systemInstruction(text: string) {
    this.#systemInstruction = text
  }

  protected newUserTurn(text: string): object {
    return { role: 'user', parts: [{ type: 'text', text }] } satisfies OpenAITurn
  }

  protected newModelTurn(parts: unknown[]): object {
    return { role: 'model', parts: [...parts] as Part[] } satisfies OpenAITurn
  }

  protected newResultsTurn(): object {
    return { role: 'results', parts: [] } satisfies OpenAITurn
  }

  protected turnParts(turn: object): unknown[] {
    return [...(turn as OpenAITurn).parts]
  }

  protected setTurnParts(turn: object, parts: unknown[]): void {
    ;(turn as OpenAITurn).parts = parts as Part[]
  }

  protected newTextPart(text: string): object {
    return { type: 'text', text } satisfies Part
  }

  protected partText(part: object): string {
    const each = part as Part
    return each.type === 'text' ? each.text : ''
  }

  protected setPartText(part: object, text: string): void {
    ;(part as { text: string }).text = text
  }

  protected partIsThought(part: object): boolean {
    return (part as Part).type === 'reasoning'
  }

  protected partIsCall(part: object): boolean {
    return (part as Part).type === 'function_call'
  }

  protected turnRequest(tools: ToolChoice | null): object {
    return requestFor(this.tools, tools ?? ToolChoice.AUTO)
  }

  protected answerNowRequest(request: object): object {
    return { ...(request as TurnRequest), choice: ToolChoice.NONE } satisfies TurnRequest
  }

  protected requestTools(request: object): ReadonlyMap<string, Tool> {
    return (request as TurnRequest).tools
  }

  protected callName(call: object): string {
    return pyStr((call as CallPart).name)
  }

  protected run(tool: Tool | undefined, call: object, signal: AbortSignal): Promise<object> {
    return handled(this.#run(tool, call as CallPart, signal))
  }

  async #run(tool: Tool | undefined, call: CallPart, signal: AbortSignal): Promise<OutputPart> {
    const response = await this.invokeTool(tool, this.callName(call), signal, async () =>
      tool?.call(readArguments(call.arguments), { signal }))
    const walk = textWalk()
    const output = writeOutput(response, walk)
    if (tool !== undefined) walk.report(tool.name)
    return { type: 'function_call_output', call_id: call.call_id, output }
  }

  protected modelStream(contents: readonly object[], request: object, signal: AbortSignal): AsyncIterable<ModelChunk> {
    // Here, and not when the stream is first read: a finalize may edit the conversation in between.
    const body = bodyOf(
      { model: this.model, instructions: this.#systemInstruction, reasoning: this.#reasoning, options: this.#options },
      contents as readonly OpenAITurn[],
      request as TurnRequest,
    )
    return this.#stream(body, signal)
  }

  /**
   * The answer to one request. Whatever goes wrong is told without what was said.
   *
   * The package tries twice more by itself, as Python's does. Its timeout, 10 minutes unless the client has another,
   * ends when the headers come, while Python's also limits the wait for each piece after them. So the wait for each
   * event is limited here, by the client's timeout. Comments that a server sends to keep the connection open are not
   * seen here: they do not prolong the wait, as they do in Python. Node's `fetch` has limits of its own, of about 5
   * minutes, for the headers and for the time between two pieces: a longer timeout needs a client with a `fetch` that
   * allows it.
   */
  async *#stream(body: object, signal: AbortSignal): AsyncGenerator<ModelChunk, void, void> {
    try {
      const stream = await this.#client.responses.create(
        body as Parameters<OpenAI['responses']['create']>[0],
        { signal },
      ) as unknown as AsyncIterable<Json> & { readonly controller?: AbortController }
      const response = new SpokenResponse()
      let isComplete = false
      const events = limitQuiet(stream, {
        ms: this.#client.timeout ?? DEFAULT_TIMEOUT_MS,
        clock: stateOf(this).clock,
        // The core aborts the request of a turn that fails, which frees the connection.
        quietError: () => new QuietError(),
      })
      for await (const event of events) {
        isComplete ||= isFinal(event)
        yield* chunksOf(event, response)
      }
      // The package ends a stream that was aborted as if the answer were over.
      signal.throwIfAborted()
      // An answer without a final event is one, as in Python. But when the connection was aborted, by a `fetch` of
      // the developer's own, the package ends the stream as if nothing were wrong, where Python throws.
      if (!isComplete && stream.controller?.signal.aborted === true) {
        throw new BrokenError('the connection was aborted before the end of the answer')
      }
      yield* response.ended()
    } catch (error) {
      signal.throwIfAborted()
      throw requestError(error, this.#client)
    }
  }
}

type Json = Readonly<Record<string, unknown>>

/** The package's own, for a client that does not say. */
const DEFAULT_TIMEOUT_MS = 600_000
