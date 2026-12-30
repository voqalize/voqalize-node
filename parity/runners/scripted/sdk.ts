/**
 * The one place where the bench's runners meet the SDK.
 *
 * Until `src/` has the names, this file declares the interface the runners need, in the shapes the
 * SDK will have. The skeleton replaces the declarations with imports from `src/` and gives
 * `loadSdk` a body; `Sdk` then makes the compiler check that the two agree. The runners and the
 * scripted brain never import from `src/` anywhere else (the generated protobuf types and `Clock`
 * aside).
 *
 * WHAT THE SDK MUST OFFER, beyond its public interface:
 *
 * 1. The clock. `runSession(socket, options)` is public and takes no clock. The hosting module also
 *    exports, for the SDK's own tests, a form with a third argument, `{ clock }`; the public one
 *    calls it with the system clock. `serve` and `attach` go through the same function. Every
 *    delay and every duration of the session comes from that clock.
 *
 * 2. The socket. `SessionSocket` below is the part of `ws` the session may use; a `WebSocket` of
 *    `ws` satisfies it as it is. The writer must look at `bufferedAmount` before each `send` and
 *    stop at its limit (64 KiB). The fake reports a stuck peer through `bufferedAmount`, so a
 *    writer that ignores it fails `lane_outbound_drop`.
 *
 * 3. Errors. `error.name` is the class name (`Unsupported`, `RequestRejected`, `WireError`,
 *    `ConfigError`, `TimeoutError`), also after bundling, and `error.message` is Python's
 *    `str(exc)`, character for character. `RequestRejected` has `code: ErrorCode | null`.
 *    A wait that ends because the turn was cut or the session closed rejects with an error named
 *    `AbortError`. `sendRtvi`, `reportStep` and `dispatch` throw; `configure` and `cancelSpeech`
 *    reject (never throw at the call).
 *
 * 4. `turn.signal` aborts when the user interrupts or the call ends, and otherwise not before the
 *    generator has finished, its `finally` included. When the SDK refuses what a turn yielded it
 *    calls `return()` first; aborting the controller to release it comes after that settled. The
 *    scripted brain tells "cut" from "closed" by this.
 *
 * 5. The codec, `WireCodec` below. It works on frame objects tagged with Python's class name in
 *    `type`. 64-bit ids and counts are bigint both ways. `init` and `data` are the parsed values:
 *    `encode` writes them (it ignores `initJson`), `decode` gives them and, for `SessionStartFrame`,
 *    the text as it came in `initJson`. A decoded frame has every field: what the wire left out is
 *    null, never undefined, in every config section too. `decode` throws on whatever Python's
 *    strict reader refuses; `decodeLenient` returns null for a body it does not know. Bare NaN and
 *    Infinity in JSON text are read, as Python reads them.
 */
import type { StandardJSONSchemaV1, StandardSchemaV1 } from '@standard-schema/spec'
import type { Clock } from '../../../src/internal/clock.ts'

// ─── The brain's side ─────────────────────────────────────────────────────────

export interface SpeechStart {
  readonly type: string
  /** Null until the SDK has consumed the yield. */
  readonly speechId: number | null
}
export interface SpeechChunk {
  readonly type: string
  readonly text: string
}
export interface SpeechEnd {
  readonly type: string
}
export type Speech = SpeechStart | SpeechChunk | SpeechEnd
export type Speaking = AsyncIterable<Speech> | Promise<void> | void

export interface Turn {
  readonly signal: AbortSignal
  race<T>(work: PromiseLike<T>): Promise<T>
}

export interface UserMessage {
  readonly text: string
  readonly language: string
}
export interface UserIdle {
  readonly level: number
  readonly idleMs: number
}
export interface RTVIMessage {
  readonly type: RTVIType
  readonly data: unknown
  readonly id: string | null
}
export interface Finalize {
  readonly speechId: number
  readonly heard: string
  readonly generated: string
  readonly interrupted: boolean
}
export interface ErrorSignal {
  readonly code: ErrorCode
  readonly message: string
  readonly fatal: boolean
}

export type Capability = 'speech_cancel' | 'string_config' | 'turn_steps' | 'redial' | 'late'
export type RTVIType =
  | 'server-message'
  | 'server-response'
  | 'error-response'
  | 'ui-command'
  | 'ui-job-group'
  | 'client-message'
  | 'send-text'
  | 'ui-event'
  | 'ui-snapshot'
  | 'ui-cancel-job-group'
export type ErrorCode =
  | 'protocol'
  | 'wire_version'
  | 'rejected'
  | 'overload'
  | 'internal'
  | 'unsupported_voice'
  | 'unsupported_language'
  | 'invalid_request'
  | 'unsupported_model'
  | 'unsupported_field'
  | 'unknown'

/** A setting left out, undefined or null is left alone. */
type Setting<T> = T | null | undefined

export interface TtsConfig {
  voice?: Setting<string>
  language?: Setting<string>
}
export interface SttConfig {
  model?: Setting<string>
  languages?: Setting<readonly string[]>
  patience?: Setting<number>
}
export interface IdleConfig {
  timeoutMs?: Setting<number>
}
export interface AckConfig {
  enabled?: Setting<boolean>
}
export interface RedialConfig {
  enabled?: Setting<boolean>
}
export interface LateConfig {
  enabled?: Setting<boolean>
  afterMs?: Setting<number>
  text?: Setting<string>
}
export interface Config {
  tts?: Setting<TtsConfig>
  stt?: Setting<SttConfig>
  idle?: Setting<IdleConfig>
  ack?: Setting<AckConfig>
  redial?: Setting<RedialConfig>
  late?: Setting<LateConfig>
}

export interface TurnStep {
  kind: string
  name: string
  durationMs: number
  provider?: string | undefined
  startMs?: number | null | undefined
  firstOutputMs?: number | null | undefined
  counts?: Readonly<Record<string, number>> | undefined
}

/** What an action made by `defineAction` returns; only the SDK looks inside. */
export interface ActionValue {
  readonly type: string
}

export interface Session {
  readonly id: string
  readonly agentId: string | null
  readonly init: Record<string, unknown>
  readonly initJson: string
  readonly capabilities: ReadonlySet<Capability>
  readonly canCancelSpeech: boolean
  readonly canConfigureStrings: boolean
  readonly canReportSteps: boolean
  readonly canRedial: boolean
  readonly canLate: boolean
  dispatch(action: ActionValue): void
  sendRtvi(type: RTVIType, data?: unknown, options?: { id?: string | undefined }): void
  end(reason?: string): void
  configure(config: Config, options?: { signal?: AbortSignal | undefined }): Promise<void>
  cancelSpeech(speechId: number | null, options?: { signal?: AbortSignal | undefined }): Promise<Finalize>
  reportStep(step: TurnStep, options?: { turnId?: number | undefined }): void
  background(promise: Promise<unknown>): void
}

/** Declared, not defined: at run time a brain extends `Sdk['Brain']`. */
export declare abstract class Brain {
  get session(): Session
  onSessionStart(session: Session): Promise<void> | void
  greet(session: Session): Promise<string | null | void> | string | null | void
  abstract onUserMessage(session: Session, msg: UserMessage, turn: Turn): Speaking
  onUserIdle(session: Session, idle: UserIdle, turn: Turn): Speaking
  onRtvi(session: Session, msg: RTVIMessage): Promise<void> | void
  onFinalize(session: Session, fin: Finalize): Promise<void> | void
  onError(session: Session, error: ErrorSignal): Promise<void> | void
  onSessionEnd(session: Session): Promise<void> | void
}

/** Any schema library with Standard Schema and Standard JSON Schema; zod 4 is one. */
export type Schema = StandardSchemaV1 & StandardJSONSchemaV1

/** An event definition, for `AppEvents`; `E` is what `parse` returns for it. */
export interface EventDefinition<E> {
  readonly type: string
  /** Carries the type only; never there at run time. */
  readonly '~event'?: E
}

export interface AppEvents<E> {
  parse(msg: RTVIMessage): E | null
}

// ─── The hosting side ─────────────────────────────────────────────────────────

/** The part of a `ws` WebSocket that a session uses. */
export interface SessionSocket {
  readonly readyState: number
  readonly bufferedAmount: number
  send(data: Uint8Array, options: { binary?: boolean }, callback?: (error?: Error) => void): void
  close(code?: number, reason?: string): void
  terminate(): void
  pause(): void
  resume(): void
  on(event: 'message', listener: (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => void): unknown
  on(event: 'close', listener: (code: number, reason: Buffer) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  off(event: 'message', listener: (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => void): unknown
  off(event: 'close', listener: (code: number, reason: Buffer) => void): unknown
  off(event: 'error', listener: (error: Error) => void): unknown
}

export interface RunSessionOptions {
  brain: (identity: { agentId: string | null }) => Brain
  sessionId: string
  allowUnverified?: boolean | undefined
  queueSize?: number | undefined
}

/** Never part of the public interface; see point 1 above. */
export interface SessionInternals {
  clock: Clock
}

// ─── The wire ─────────────────────────────────────────────────────────────────

export type Frame =
  | {
      type: 'SessionStartFrame'
      sessionId: string
      turnId: bigint
      init: unknown
      initJson: string
      wireVersion: number
      capabilities: ReadonlySet<Capability>
    }
  | { type: 'UserMessageFrame'; turnId: bigint; text: string; language: string }
  | { type: 'UserIdleFrame'; turnId: bigint; level: number; idleMs: number }
  | { type: 'InterruptionFrame'; throughTurn: bigint }
  | { type: 'FinalizeFrame'; speechId: bigint; heardText: string }
  | { type: 'ResponseFrame'; requestId: bigint; accepted: boolean; detail: string; code: ErrorCode | null }
  | { type: 'SpeechStartFrame'; speechId: bigint; turnId: bigint }
  | { type: 'SpeechChunkFrame'; speechId: bigint; text: string }
  | { type: 'SpeechEndFrame'; speechId: bigint }
  | { type: 'SpeechCancelFrame'; speechId: bigint }
  | {
      type: 'TurnStepFrame'
      turnId: bigint
      kind: string
      name: string
      provider: string
      startMs: number
      durationMs: number
      firstOutputMs: number | null
      counts: Readonly<Record<string, bigint>>
    }
  | { type: 'ConfigureFrame'; requestId: bigint; config: Config }
  | { type: 'RTVIFrame'; rtviType: RTVIType; data: unknown; id: string | null; turnId: bigint | null }
  | { type: 'EndFrame' }
  | { type: 'CancelFrame'; reason: string | null }
  | { type: 'ErrorFrame'; code: ErrorCode; message: string; fatal: boolean }

export interface WireCodec {
  encode(frame: Frame): Uint8Array
  /** Throws on bytes that are not a frame this build knows. */
  decode(data: Uint8Array): Frame
  /** The same, but null for a body this build does not know. */
  decodeLenient(data: Uint8Array): Frame | null
}

// ─── All of it ────────────────────────────────────────────────────────────────

export interface Sdk {
  /** What the results call this SDK: its npm name, and more if useful. */
  source: string
  Brain: typeof Brain
  SpeechStart: new () => SpeechStart
  SpeechChunk: new (text: string) => SpeechChunk
  SpeechEnd: new () => SpeechEnd
  defineAction<S extends Schema>(
    name: string,
    schema: S,
  ): (fields: StandardSchemaV1.InferInput<S>) => ActionValue
  defineEvent<const N extends string, S extends Schema>(
    name: N,
    schema: S,
  ): EventDefinition<{ event: N; payload: StandardSchemaV1.InferOutput<S> }>
  AppEvents: new <E>(...events: EventDefinition<E>[]) => AppEvents<E>
  runSession(socket: SessionSocket, options: RunSessionOptions, internals: SessionInternals): Promise<void>
  codec: WireCodec
}

/** The SDK in `src/`. */
export async function loadSdk(): Promise<Sdk> {
  throw new Error('src/ has no SDK yet: the skeleton fills in loadSdk() in parity/runners/scripted/sdk.ts')
}
