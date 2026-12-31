/** Ports wire/test_serialize_roundtrip.py: what is written reads back the same. */
import { create, toBinary } from '@bufbuild/protobuf'
import { describe, expect, test } from 'vitest'
import * as pb from '../../src/wire/gen/voqalize/frames/frames_pb.ts'
import {
  CancelFrame, Capability, ConfigureFrame, EndFrame, ErrorCode, ErrorFrame, FinalizeFrame, InterruptionFrame,
  ResponseFrame, RTVIFrame, RTVIType, SessionStartFrame, SpeechCancelFrame, SpeechChunkFrame, SpeechEndFrame,
  SpeechStartFrame, TurnStepFrame, UserIdleFrame, UserMessageFrame, WIRE_VERSION, WireSerializer, type Config, type Frame,
} from '../../src/wire/index.ts'

const serializer = new WireSerializer()
const roundTrip = (frame: Frame): Frame => serializer.deserialize(serializer.serialize(frame))

const frames: Frame[] = [
  new SessionStartFrame({ turnId: 1n, sessionId: 'sess-123', init: { greet: 'hello', n: 7, deep: { k: [1, 2, 3] } } }),
  new SessionStartFrame({ turnId: 1n, sessionId: 'sess-456', capabilities: new Set([Capability.SPEECH_CANCEL]) }),
  new UserMessageFrame({ turnId: 4n, text: 'hello there' }),
  new UserIdleFrame({ turnId: 5n, level: 2, idleMs: 30000 }),
  new InterruptionFrame({ throughTurn: 9n }),
  new FinalizeFrame({ speechId: 3n, heardText: 'ok, scheduled' }),
  new FinalizeFrame({ speechId: 4n, heardText: 'partial...' }),
  new SpeechStartFrame({ speechId: 7n, turnId: 4n }),
  new SpeechChunkFrame({ speechId: 7n, text: 'hi' }),
  new SpeechChunkFrame({ speechId: 7n, text: ' world' }),
  new SpeechEndFrame({ speechId: 7n }),
  new SpeechCancelFrame({ speechId: 7n }),
  new TurnStepFrame({
    turnId: 4n, kind: 'model', name: 'some-model', provider: 'some-company', startMs: 12, durationMs: 2400, firstOutputMs: 830,
    counts: { input_tokens: 5123n, cached_input_tokens: 4096n, cache_write_tokens: 0n, output_tokens: 41n, reasoning_tokens: 12n },
  }),
  // What was not reported stays out: no first output, no counts. A zero that was reported stays a zero.
  new TurnStepFrame({ turnId: 5n, kind: 'database', name: 'orders', durationMs: 7 }),
  new TurnStepFrame({ turnId: 5n, kind: 'tool', name: 'ping', counts: { rows: 0n } }),
  new RTVIFrame({ type: RTVIType.UI_COMMAND, data: { command: 'open_panel', payload: { panel: 'orders' } }, turnId: 4n }),
  new RTVIFrame({ type: RTVIType.CLIENT_MESSAGE, data: { t: 'tap', d: { id: 3 } }, id: 'req-1' }),
  new ResponseFrame({ requestId: 3n, accepted: true }),
  new ResponseFrame({ requestId: 4n, accepted: false, detail: "no recognizer for language 'sat'" }),
  new EndFrame(),
  new CancelFrame({ reason: 'user_left' }),
  new CancelFrame(),
  new ErrorFrame({ code: ErrorCode.OVERLOAD, message: 'upstream timeout', fatal: false }),
  new ErrorFrame({ code: ErrorCode.WIRE_VERSION, message: 'bad wire', fatal: true }),
]

test.each(frames.map((frame) => [frame.frame, frame] as const))('%s', (_name, frame) => {
  const bytes = serializer.serialize(frame)
  expect(bytes).toBeInstanceOf(Uint8Array)
  const out = serializer.deserialize(bytes)
  // `initJson` is what came over the wire, so a frame made here has none.
  const expected = frame.frame === 'SessionStartFrame' ? new SessionStartFrame({ ...frame, initJson: JSON.stringify(frame.init) }) : frame
  expect(out).toStrictEqual(expected)
})

const configs: Config[] = [
  { tts: { voice: 'aurivox-1/gauri', language: 'hi' }, stt: { languages: ['hi'] }, idle: { timeoutMs: 0 } },
  // The legs differ on purpose: Assamese is understood, and spoken with a Hindi voice.
  { stt: { languages: ['as'] }, tts: { language: 'hi' } },
  { tts: { voice: 'aurivox-1/gaurav' } },
  // Off must stay off, and not become "unset", which is on.
  { ack: { enabled: false } },
  { ack: { enabled: true } },
  { redial: { enabled: true } },
  { redial: { enabled: false } },
  { redial: {} },
  { late: { enabled: false } },
  { late: { enabled: true, afterMs: 20000, text: 'One moment.' } },
  // '' goes back to Voqalize's own line, so it must stay '' and not become unset.
  { late: { text: '' } },
  { late: {} },
  // 0 must stay 0.
  { stt: { patience: 0 } },
  { stt: { patience: 10 } },
  { stt: { languages: ['ta'], patience: 3 }, tts: { language: 'ta' } },
]
const NOTHING_SET = {
  tts: { voice: null, language: null },
  stt: { languages: [], patience: null, model: null },
  idle: { timeoutMs: null },
  ack: { enabled: null },
  redial: { enabled: null },
  late: { enabled: null, afterMs: null, text: null },
} as const

test.each(configs.map((config) => [JSON.stringify(config), config] as const))('ConfigureFrame %s', (_name, config) => {
  // Every section and setting that was not named reads as null.
  const expected = Object.fromEntries(
    Object.entries(NOTHING_SET).map(([name, unset]) => {
      const section = config[name as keyof Config]
      return [name, section ? { ...unset, ...section } : null]
    }),
  )
  expect(roundTrip(new ConfigureFrame({ requestId: 1n, config }))).toStrictEqual(new ConfigureFrame({ requestId: 1n, config: expected }))
})

test('the session start carries the wire version', () => {
  expect(roundTrip(new SessionStartFrame({ turnId: 1n, sessionId: 's' }))).toMatchObject({ wireVersion: WIRE_VERSION })
})

describe('capabilities', () => {
  const read = (capabilities: number[]): Frame => {
    const value = { sessionId: 's', turnId: 1n, capabilities: capabilities as pb.Capability[] }
    return serializer.deserialize(toBinary(pb.EnvelopeSchema, create(pb.EnvelopeSchema, { body: { case: 'sessionStart', value } })))
  }
  test('one that this build does not know is dropped', () => {
    expect(read([pb.Capability.SPEECH_CANCEL, 999])).toMatchObject({ capabilities: new Set([Capability.SPEECH_CANCEL]) })
  })
  test('redial decodes', () => {
    expect(read([pb.Capability.REDIAL])).toMatchObject({ capabilities: new Set([Capability.REDIAL]) })
  })
  test('none decodes as none', () => {
    expect(roundTrip(new SessionStartFrame({ turnId: 1n, sessionId: 's' }))).toMatchObject({ capabilities: new Set() })
  })
})

test('the turn id of an RTVI frame is null when unset', () => {
  expect(roundTrip(new RTVIFrame({ type: RTVIType.SERVER_MESSAGE, data: { a: 1 } }))).toMatchObject({ turnId: null, id: null })
})

test('an empty change still names its op', () => {
  expect(roundTrip(new ConfigureFrame({ requestId: 9n }))).toStrictEqual(
    new ConfigureFrame({ requestId: 9n, config: { tts: null, stt: null, idle: null, ack: null, redial: null, late: null } }),
  )
})

test('an unset section stays unset', () => {
  const out = roundTrip(new ConfigureFrame({ requestId: 9n, config: { tts: { voice: 'aurivox-1/gauri' } } }))
  expect(out).toMatchObject({ config: { idle: null, ack: null, stt: null, tts: { language: null } } })
})
