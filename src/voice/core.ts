import { Brain } from '../brain.ts'
import type { Finalize, Speech, Turn, UserMessage } from '../events.ts'
import { notImplemented } from '../internal/not-implemented.ts'
import type { Session } from '../session.ts'
import type { ModelChunk, ToolChoice } from './model.ts'
import { RETRY_TEXT } from './retry-text.ts'
import type { Tool } from './tool.ts'

/** The options of `VoiceCore`. */
export interface VoiceCoreOptions {
  /** The model's name, as your provider writes it. */
  readonly model: string
  /**
   * How many times one turn may ask the model again for the result of a tool with
   * `needsResultNow`. 6 by default. The last time it may call no tool, so it has to answer.
   */
  readonly maxToolHops?: number | undefined
  /** Whether to add each model request and tool to the record of the call. True by default. */
  readonly reportSteps?: boolean | undefined
}

/**
 * The part of a brain that is the same for every model: it speaks while the model writes, runs
 * tools, and keeps the conversation as the caller heard it. `OpenAIBrain` and `GeminiBrain` are
 * built on it.
 *
 * To connect another model, extend it and write the abstract methods. Each answers one small
 * question about your model's own types. `Message` is one entry of the conversation as your model
 * takes it, and `Request` the settings of one request.
 */
export abstract class VoiceCore<Message, Request> extends Brain {
  /** The company that bills for the model, as the record of the call names it. */
  readonly provider: string = ''

  constructor(_options: VoiceCoreOptions) {
    super()
    notImplemented('VoiceCore', 2)
  }

  /** The model that every request names. */
  get model(): string {
    return notImplemented('VoiceCore.model', 2)
  }

  /** What the model can do. Override it. It is read once per turn. */
  get tools(): readonly Tool[] {
    return []
  }

  /**
   * Tells the model something without starting a turn, usually what the caller just did on screen:
   * `this.appendNote('(They set the quantity to 3.)')`. Write what happened, in one sentence, not
   * the whole state of the screen. Safe at any time, also inside a tool.
   */
  appendNote(_text: string): void {
    notImplemented('VoiceCore.appendNote', 2)
  }

  /**
   * Speaks a line of your own inside a turn: `yield* this.sayLine('One moment.')`. The model does
   * not learn of it unless you pass `remember: true`. Use this and not a `SpeechStart` of your own,
   * which would mix up what the caller heard of the model's words.
   */
  sayLine(
    _line: string,
    _options: { readonly remember?: boolean | undefined } = {},
  ): AsyncGenerator<Speech, void, void> {
    return notImplemented('VoiceCore.sayLine', 2)
  }

  /** Adds what the caller said to the conversation, and answers with `respond`. */
  override onUserMessage(_session: Session, _msg: UserMessage, _turn: Turn): AsyncGenerator<Speech, void, void> {
    return notImplemented('VoiceCore.onUserMessage', 2)
  }

  /**
   * Has the model answer the conversation as it is. Override it to add to every turn, and call
   * `super.respond(session)` in it.
   */
  respond(_session: Session): AsyncGenerator<Speech, void, void> {
    return notImplemented('VoiceCore.respond', 2)
  }

  /**
   * The same with a limit on the tools: `ToolChoice.NONE` makes the model speak, and
   * `ToolChoice.only('name')` makes it call that one. It does not go through your `respond`.
   */
  respondWith(_session: Session, _options: { readonly tools: ToolChoice }): AsyncGenerator<Speech, void, void> {
    return notImplemented('VoiceCore.respondWith', 2)
  }

  /**
   * Cuts the conversation to what the caller heard. If you override it, call
   * `super.onFinalize(session, fin)`.
   */
  override onFinalize(_session: Session, _fin: Finalize): Promise<void> | void {
    notImplemented('VoiceCore.onFinalize', 2)
  }

  /**
   * Runs one function call and gives what the model should read: `{ result }`, or `{ error }` when
   * the tool failed or `tool` is undefined. For your `run`: hand it the `signal` that `run` got. It
   * also logs a slow or failed tool. When the caller talks over the turn it rejects instead, and
   * logs nothing, because a tool that was stopped did not fail.
   */
  protected invokeTool(
    _tool: Tool | undefined,
    _name: string,
    _signal: AbortSignal,
    _run: () => Promise<unknown>,
  ): Promise<{ result: unknown } | { error: string }> {
    return notImplemented('VoiceCore.invokeTool', 2)
  }

  // ─── What a connection to another model writes ────────────────────────────

  /** A message from the caller with this text. */
  protected abstract newUserTurn(text: string): Message

  /** A message from the model with these parts. */
  protected abstract newModelTurn(parts: unknown[]): Message

  /** An empty message to hold the results of tools. */
  protected abstract newResultsTurn(): Message

  /**
   * The note for the model when it wrote a function call as text. It goes with the one new attempt
   * and never into the conversation. By default, `RETRY_TEXT` as the caller's message.
   */
  protected retryNoteTurn(): Message {
    return this.newUserTurn(RETRY_TEXT)
  }

  /** The parts of a message, in order, as a new array. */
  protected abstract turnParts(turn: Message): unknown[]

  /** Replaces the parts of a message, in place. */
  protected abstract setTurnParts(turn: Message, parts: unknown[]): void

  /** A part with these words. */
  protected abstract newTextPart(text: string): unknown

  /** The words of a part, or `''` when it has none. */
  protected abstract partText(part: unknown): string

  /** Replaces the words of a text part, in place. */
  protected abstract setPartText(part: unknown, text: string): void

  /** Whether a part is the model's reasoning, which is never spoken. */
  protected abstract partIsThought(part: unknown): boolean

  /** Whether a part is a function call. */
  protected abstract partIsCall(part: unknown): boolean

  /**
   * The settings of this turn's requests: your instructions and `this.tools`, limited by `tools`
   * unless that is null. Called once per turn, so read `this.tools` here.
   */
  protected abstract turnRequest(tools: ToolChoice | null): Request

  /** The same settings, with every tool still declared and none that may be called. */
  protected abstract answerNowRequest(request: Request): Request

  /** The tools that these settings declare, by the name the model calls. */
  protected abstract requestTools(request: Request): ReadonlyMap<string, Tool>

  /** The name of the tool that a function call asks for. */
  protected abstract callName(call: unknown): string

  /**
   * Runs one function call with `invokeTool` and gives the part to send back. `tool` is undefined
   * when no tool has that name. Pass `signal` on to `tool.call`.
   */
  protected abstract run(tool: Tool | undefined, call: unknown, signal: AbortSignal): Promise<unknown>

  /**
   * One request to the model, as it writes. Pass `signal` to your model's library: it aborts when
   * the caller talks over the turn, and when nobody reads the stream any more.
   */
  protected abstract modelStream(
    contents: readonly Message[],
    request: Request,
    signal: AbortSignal,
  ): AsyncIterable<ModelChunk>
}
