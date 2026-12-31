/**
 * The one place where the bench's runners meet the SDK.
 *
 * The runners and the scripted brain import the SDK's names from here and never from `src/` (the
 * generated protobuf types and `Clock` aside). `Sdk` is what they need of it; `loadSdk` returns the
 * one in `src/`, so the compiler checks that the two agree.
 *
 * WHAT THE SDK MUST OFFER, beyond its public interface:
 *
 * 1. The clock. `runSession(socket, options)` is public and takes no clock. `runSessionWith` in
 *    `src/hosting/run-session.ts` takes a third argument, `{ clock }`; the public one calls it with
 *    the system clock. `serve` and `attach` go through the same function. Every
 *    delay and every duration of the session comes from that clock.
 *
 * 2. The socket. `SessionSocket` is the part of `ws` the session may use; a `WebSocket` of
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
 *    `frame` (`RTVIFrame` has a `type` of its own). 64-bit ids and counts are bigint both ways. `init` and `data` are the parsed values:
 *    `encode` writes them (it ignores `initJson`), `decode` gives them and, for `SessionStartFrame`,
 *    the text as it came in `initJson`. A decoded frame has every field: what the wire left out is
 *    null, never undefined, in every config section too. `decode` throws on whatever Python's
 *    strict reader refuses; `decodeLenient` returns null for a body it does not know. Bare NaN and
 *    Infinity in JSON text are read, as Python reads them.
 */
import { existsSync } from 'node:fs'
import packageJson from '../../../package.json' with { type: 'json' }
import { defineAction } from '../../../src/actions.ts'
import { AppEvents, defineEvent } from '../../../src/app-events.ts'
import { Brain } from '../../../src/brain.ts'
import { SpeechChunk, SpeechEnd, SpeechStart } from '../../../src/events.ts'
import type { SessionSocket } from '../../../src/hosting/channel.ts'
import type { RunSessionOptions } from '../../../src/hosting/options.ts'
import { runSessionWith } from '../../../src/hosting/run-session.ts'
import type { Clock } from '../../../src/internal/clock.ts'
import { setLogSink, type LogLevel } from '../../../src/internal/logger.ts'
import type { Frame } from '../../../src/wire/frames.ts'
import { WireSerializer } from '../../../src/wire/serializer.ts'

export type { ActionValue } from '../../../src/actions.ts'
export type { EventDefinition } from '../../../src/app-events.ts'
export type {
  ErrorSignal,
  Finalize,
  RTVIMessage,
  Speaking,
  Speech,
  Turn,
  TurnStep,
  UserIdle,
  UserMessage,
} from '../../../src/events.ts'
export type { Schema } from '../../../src/schema.ts'
export type { Session } from '../../../src/session.ts'
export type { Config } from '../../../src/wire/config.ts'
export type { Capability, ErrorCode, RTVIType } from '../../../src/wire/vocabulary.ts'
export type * as StageTypes from '../../../src/stage/index.ts'
export type { AppEvents, Brain, Frame, RunSessionOptions, SessionSocket }

/** Never part of the public interface; see point 1 above. */
export interface SessionInternals {
  readonly clock: Clock
}

export interface WireCodec {
  encode(frame: Frame): Uint8Array
  /** Throws on bytes that are not a frame this build knows. */
  decode(data: Uint8Array): Frame
  /** The same, but null for a body this build does not know. */
  decodeLenient(data: Uint8Array): Frame | null
}

export interface Sdk {
  /** What the results call this SDK: its npm name, and more if useful. */
  readonly source: string
  readonly Brain: typeof Brain
  readonly SpeechStart: typeof SpeechStart
  readonly SpeechChunk: typeof SpeechChunk
  readonly SpeechEnd: typeof SpeechEnd
  readonly defineAction: typeof defineAction
  readonly defineEvent: typeof defineEvent
  readonly AppEvents: typeof AppEvents
  runSession(socket: SessionSocket, options: RunSessionOptions, internals: SessionInternals): Promise<void>
  readonly codec: WireCodec
  /** Throws the SDK's log lines away. */
  silence(): void
}

const SOURCE = `${packageJson.name} ${packageJson.version}`

/** The SDK in `src/`. */
export async function loadSdk(): Promise<Sdk> {
  const serializer = new WireSerializer()
  return {
    source: SOURCE,
    Brain,
    SpeechStart,
    SpeechChunk,
    SpeechEnd,
    defineAction,
    defineEvent,
    AppEvents,
    runSession: runSessionWith,
    silence: () => setLogSink(() => {}),
    codec: {
      encode: (frame) => serializer.serialize(frame),
      decode: (data) => serializer.deserialize(data),
      decodeLenient: (data) => serializer.deserializeMessage(data),
    },
  }
}

type Stage = typeof import('../../../src/stage/index.ts')

/** What the Stage runner needs. Everything but `source` and `capture` is a public name of `./stage`. */
export interface StageSdk
  extends Pick<Stage, 'landedAsk' | 'loadSpec' | 'matchLabel' | 'Mirror' | 'Move' | 'MoveSet' | 'Stage' | 'StagePageEvents'> {
  readonly source: string
  readonly SpeechStart: typeof SpeechStart
  readonly SpeechChunk: typeof SpeechChunk
  readonly SpeechEnd: typeof SpeechEnd
  /** Gives every line that the SDK logs to `sink`; null throws them away. */
  capture(sink: ((level: LogLevel, message: string) => void) | null): void
}

const capture: StageSdk['capture'] = (sink) => setLogSink(({ level, message }) => sink?.(level, message))

export async function loadStageSdk(): Promise<StageSdk> {
  const stage = await import('../../../src/stage/index.ts')
  return { ...stage, source: SOURCE, SpeechStart, SpeechChunk, SpeechEnd, capture }
}

/** What the runner of the ready-made brains needs. */
export interface BrainSdk extends Pick<Sdk, 'source' | 'runSession' | 'silence'> {
  readonly GeminiBrain: typeof import('../../../src/gemini/index.ts').GeminiBrain
  readonly OpenAIBrain: typeof import('../../../src/openai/index.ts').OpenAIBrain
  readonly tool: typeof import('../../../src/voice/index.ts').tool
  readonly ToolChoice: typeof import('../../../src/voice/index.ts').ToolChoice
  /** The conversation of a brain, turn by turn. */
  historyOf(brain: Brain): readonly unknown[]
  setVoiceClock(brain: Brain, clock: Clock): void
}

/** `src/voice/internals.ts` (doc/phase2-seams.md). No `index.ts` exports it. */
type VoiceInternals = Pick<BrainSdk, 'historyOf' | 'setVoiceClock'>

/** Until the file is there, the first use of it fails, and with it every case. */
async function voiceInternals(): Promise<VoiceInternals> {
  const file = new URL('../../../src/voice/internals.ts', import.meta.url)
  if (existsSync(file)) return (await import(file.href)) as VoiceInternals
  const missing = (): never => {
    throw new Error('src/voice/internals.ts is not written yet: it comes in phase 2')
  }
  return { historyOf: missing, setVoiceClock: missing }
}

export async function loadBrainSdk(): Promise<BrainSdk> {
  const [{ GeminiBrain }, { OpenAIBrain }, { tool, ToolChoice }, { historyOf, setVoiceClock }] = await Promise.all([
    import('../../../src/gemini/index.ts'),
    import('../../../src/openai/index.ts'),
    import('../../../src/voice/index.ts'),
    voiceInternals(),
  ])
  const { source, runSession, silence } = await loadSdk()
  return { source, runSession, silence, GeminiBrain, OpenAIBrain, tool, ToolChoice, historyOf, setVoiceClock }
}
