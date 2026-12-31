import type { ActionValue } from './actions.ts'
import type { Finalize, TurnStep } from './events.ts'
import type { Config } from './wire/config.ts'
import type { Capability, RTVIType } from './wire/vocabulary.ts'

/**
 * How long `configure` and `cancelSpeech` wait for Voqalize's answer before they give up with a
 * `TimeoutError`.
 */
export const REQUEST_TIMEOUT_MS = 10_000

/**
 * One call. Every callback gets it, and `this.session` is the same one. Its methods may be called
 * at any time, also from work that goes on after the turn that started it.
 *
 * It holds nothing of yours: keep the conversation and your own state on your brain.
 */
export interface Session {
  /** The call's id, the same everywhere in Voqalize. */
  readonly id: string
  /**
   * The agent that this call is for, as proven by its token. Null when no token was checked: with
   * `allowUnverified`, or behind `serve()`, where only your agent's calls arrive.
   */
  readonly agentId: string | null
  /** What your app passed when it started the call. */
  readonly init: Record<string, unknown>
  /** The same as JSON text, for whole numbers above 2^53, which `init` rounds. */
  readonly initJson: string
  /** What the Voqalize serving this call can do. The `can…` properties are easier to read. */
  readonly capabilities: ReadonlySet<Capability>
  /** Whether `cancelSpeech` works on this call. */
  readonly canCancelSpeech: boolean
  /** Whether `configure` may name a voice, a model or a language on this call. */
  readonly canConfigureStrings: boolean
  /** Whether `reportStep` works on this call. */
  readonly canReportSteps: boolean
  /** Whether `configure` may set `redial` on this call. */
  readonly canRedial: boolean
  /** Whether `configure` may set `late` on this call. */
  readonly canLate: boolean

  /**
   * Has the app do something on screen. Nothing comes back. Inside a turn it keeps its place among
   * the words you yield.
   */
  dispatch(action: ActionValue): void

  /**
   * Sends one message to the app. Only the kinds that a brain may send: `server-message`,
   * `server-response`, `error-response`, `ui-command` and `ui-job-group`; any other throws a
   * `WireError`. To answer a request, pass the `id` of the message you answer.
   */
  sendRtvi(type: RTVIType, data?: unknown, options?: { readonly id?: string | null | undefined }): void

  /**
   * Ends the call, once everything already spoken has played. To say goodbye, yield it first and
   * then call this.
   */
  end(reason?: string): void

  /**
   * Changes the call's settings. Resolves when Voqalize has accepted them. Rejects with
   * `ConfigError` when they cannot be right, `Unsupported` when this Voqalize is too old for them,
   * `RequestRejected` when it refuses them, `TimeoutError` when it does not answer, and an
   * `AbortError` when the call has ended.
   *
   * With a `signal`, an abort stops the waiting; the change may still happen.
   */
  configure(config: Config, options?: { readonly signal?: AbortSignal | undefined }): Promise<void>

  /**
   * Takes back one piece of speech: what has not played is dropped. Resolves with what the caller
   * heard of it. Give it the `speechId` of your `SpeechStart`. The turn goes on, and you may begin
   * a new piece of speech in it; what you still yield for the old one is dropped.
   *
   * Rejects with `Unsupported` when `canCancelSpeech` is false, with a `RangeError` for an id this
   * call never had, with `TimeoutError` when Voqalize does not answer, and with an `AbortError` when
   * the call has ended. Do not wait for another
   * piece of speech inside `onFinalize` or `onError`: the answer comes after them.
   */
  cancelSpeech(
    speechId: number | null,
    options?: { readonly signal?: AbortSignal | undefined },
  ): Promise<Finalize>

  /**
   * Adds one piece of work to the record of the call, when it ends. The ready-made brains already
   * report their model requests and tools. It goes with the turn it is called from; elsewhere,
   * name one with `turnId`. Throws `Unsupported` when `canReportSteps` is false.
   */
  reportStep(step: TurnStep, options?: { readonly turnId?: number | null | undefined }): void

  /**
   * Takes work that nobody waits for. If it fails, the error is logged; without this it would end
   * the whole process, with every other call in it.
   */
  background(promise: Promise<unknown>): void
}
