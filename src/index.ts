/**
 * `@voqalize/agent-sdk`: write the brain of a Voqalize voice agent. Extend `Brain`, then run it
 * with `attach`, `runSession` or `serve`.
 */
export { Brain } from './brain.ts'
export {
  Finalize,
  SpeechChunk,
  SpeechEnd,
  SpeechStart,
  type ErrorSignal,
  type RTVIMessage,
  type Speaking,
  type Speech,
  type Turn,
  type TurnStep,
  type UserIdle,
  type UserMessage,
} from './events.ts'
export { REQUEST_TIMEOUT_MS, type Session } from './session.ts'
export { defineAction, type ActionDefinition, type ActionValue } from './actions.ts'
export { AppEvents, defineEvent, type AppEvent, type EventDefinition } from './app-events.ts'
export type { Schema } from './schema.ts'
export {
  ConfigError,
  RequestRejected,
  SessionRejected,
  TimeoutError,
  Unsupported,
  WireError,
} from './errors.ts'
export type {
  AckConfig,
  Config,
  IdleConfig,
  LateConfig,
  RedialConfig,
  SttConfig,
  TtsConfig,
} from './wire/config.ts'
export { Capability, ErrorCode, RTVIType } from './wire/vocabulary.ts'
export { configureLogging, sessionContext } from './log.ts'
export { attach } from './hosting/attach.ts'
export type { Channel, SessionSocket } from './hosting/channel.ts'
export type {
  AttachOptions,
  BrainFactory,
  Identity,
  RunSessionOptions,
  ServeOptions,
} from './hosting/options.ts'
export { runSession } from './hosting/run-session.ts'
export { serve } from './hosting/serve.ts'
export { BRAIN_AUDIENCE, verifyToken } from './hosting/token.ts'
