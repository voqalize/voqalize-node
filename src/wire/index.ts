/**
 * `@voqalize/agent-sdk/wire`: the messages between Voqalize and a brain, and the connections that
 * carry them. You need this only to build a tool of your own; a brain never touches it.
 */
export {
  CancelFrame,
  ConfigureFrame,
  EndFrame,
  ErrorFrame,
  FinalizeFrame,
  InterruptionFrame,
  ResponseFrame,
  RTVIFrame,
  SessionStartFrame,
  SpeechCancelFrame,
  SpeechChunkFrame,
  SpeechEndFrame,
  SpeechStartFrame,
  TurnStepFrame,
  UserIdleFrame,
  UserMessageFrame,
  WIRE_VERSION,
  type ConfigureRequest,
  type Frame,
} from './frames.ts'
export {
  PATIENCE_MAX,
  PATIENCE_MIN,
  type AckConfig,
  type Config,
  type IdleConfig,
  type LateConfig,
  type RedialConfig,
  type SttConfig,
  type TtsConfig,
} from './config.ts'
export { ConfigError } from '../errors.ts'
export { Capability, ErrorCode, RTVIType } from './vocabulary.ts'
export {
  AuthRejected,
  MalformedFrameError,
  PermanentClose,
  UnsupportedFrameError,
  WireClosed,
} from './errors.ts'
export { MultiplexedWire, Wire, type OnReconnect, type WireConfig } from './transport.ts'
export { WireSerializer } from './serializer.ts'
