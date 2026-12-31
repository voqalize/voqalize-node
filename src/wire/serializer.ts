import { create, getOption, toBinary, type MessageInitShape } from '@bufbuild/protobuf'
import { BinaryWriter, WireType } from '@bufbuild/protobuf/wire'
import { checkConfig } from '../internal/config-rules.ts'
import { log } from '../internal/logger.ts'
import type { Config } from './config.ts'
import { readEnvelope } from './envelope.ts'
import { MalformedFrameError, UnsupportedFrameError } from './errors.ts'
import {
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
  type Frame,
} from './frames.ts'
import * as pb from './gen/voqalize/frames/frames_pb.ts'
import { pyRepr } from '../internal/py-repr.ts'
import { refusedInit } from '../internal/refused-init.ts'
import { errorMessage, isA } from '../internal/safe-text.ts'
import { readJson, writeJson } from './json.ts'
import { Capability, ErrorCode, RTVIType } from './vocabulary.ts'

// ─── The names and their numbers ──────────────────────────────────────────────

const CODE_TO_PB: Readonly<Record<ErrorCode, number>> = {
  [ErrorCode.PROTOCOL]: pb.ErrorCode.PROTOCOL,
  [ErrorCode.WIRE_VERSION]: pb.ErrorCode.WIRE_VERSION,
  [ErrorCode.REJECTED]: pb.ErrorCode.REJECTED,
  [ErrorCode.OVERLOAD]: pb.ErrorCode.OVERLOAD,
  [ErrorCode.INTERNAL]: pb.ErrorCode.INTERNAL,
  [ErrorCode.UNSUPPORTED_VOICE]: pb.ErrorCode.UNSUPPORTED_VOICE,
  [ErrorCode.UNSUPPORTED_LANGUAGE]: pb.ErrorCode.UNSUPPORTED_LANGUAGE,
  [ErrorCode.INVALID_REQUEST]: pb.ErrorCode.INVALID_REQUEST,
  [ErrorCode.UNSUPPORTED_MODEL]: pb.ErrorCode.UNSUPPORTED_MODEL,
  [ErrorCode.UNSUPPORTED_FIELD]: pb.ErrorCode.UNSUPPORTED_FIELD,
  // Not a kind of its own on the wire: it is how a kind that this version does not know reads.
  [ErrorCode.UNKNOWN]: pb.ErrorCode.UNSPECIFIED,
}

const RTVI_TO_PB: Readonly<Record<RTVIType, number>> = {
  [RTVIType.SERVER_MESSAGE]: pb.RTVIType.RTVI_TYPE_SERVER_MESSAGE,
  [RTVIType.SERVER_RESPONSE]: pb.RTVIType.RTVI_TYPE_SERVER_RESPONSE,
  [RTVIType.ERROR_RESPONSE]: pb.RTVIType.RTVI_TYPE_ERROR_RESPONSE,
  [RTVIType.UI_COMMAND]: pb.RTVIType.RTVI_TYPE_UI_COMMAND,
  [RTVIType.UI_JOB_GROUP]: pb.RTVIType.RTVI_TYPE_UI_JOB_GROUP,
  [RTVIType.CLIENT_MESSAGE]: pb.RTVIType.RTVI_TYPE_CLIENT_MESSAGE,
  [RTVIType.SEND_TEXT]: pb.RTVIType.RTVI_TYPE_SEND_TEXT,
  [RTVIType.UI_EVENT]: pb.RTVIType.RTVI_TYPE_UI_EVENT,
  [RTVIType.UI_SNAPSHOT]: pb.RTVIType.RTVI_TYPE_UI_SNAPSHOT,
  [RTVIType.UI_CANCEL_JOB_GROUP]: pb.RTVIType.RTVI_TYPE_UI_CANCEL_JOB_GROUP,
}

const CAPABILITY_TO_PB: Readonly<Record<Capability, number>> = {
  [Capability.SPEECH_CANCEL]: pb.Capability.SPEECH_CANCEL,
  [Capability.STRING_CONFIG]: pb.Capability.STRING_CONFIG,
  [Capability.TURN_STEPS]: pb.Capability.TURN_STEPS,
  [Capability.REDIAL]: pb.Capability.REDIAL,
  [Capability.LATE]: pb.Capability.LATE,
}

function reversed<T extends string>(table: Readonly<Record<T, number>>): ReadonlyMap<number, T> {
  return new Map((Object.entries(table) as [T, number][]).map(([name, number]) => [number, name]))
}
const RTVI_FROM_PB = reversed(RTVI_TO_PB)
const CAPABILITY_FROM_PB = reversed(CAPABILITY_TO_PB)
const CODE_FROM_PB = reversed(CODE_TO_PB)

/** A kind that a newer Voqalize added reads as unknown, never as `internal`: it may be the caller's mistake. */
const codeFromPb = (code: number): ErrorCode => CODE_FROM_PB.get(code) ?? ErrorCode.UNKNOWN

// Older brains name a voice and a language by number. The ids and tags stand in the proto, as options
// of the enum values, and are read from there. A voice has two names under one number: the
// `VOICE_AURIVOX_` one is today's.
const VOICES: ReadonlyMap<number, string> = new Map(
  pb.VoiceSchema.values
    .filter((value) => value.name.startsWith('VOICE_AURIVOX_'))
    .map((value) => [value.number, getOption(value, pb.voice_id)]),
)
const LANGUAGES: ReadonlyMap<number, string> = new Map(
  pb.LanguageSchema.values
    .filter((value) => value.number !== 0)
    .map((value) => [value.number, getOption(value, pb.iso_code)]),
)

// ─── Checks of what goes out ──────────────────────────────────────────────────
//
// The types say all this already. JavaScript callers have no types, and a wrong value must not leave
// as some other value. No message holds the value: it may be what somebody said.

function named<T>(table: Readonly<Record<string, T>>, name: string, what: string): T {
  if (typeof name !== 'string' || !Object.hasOwn(table, name)) throw new TypeError(`${what} is not one the wire has`)
  return table[name]!
}

function text(value: string, what: string): string {
  if (typeof value !== 'string') throw new TypeError(`${what} must be a string`)
  if (!value.isWellFormed()) throw new TypeError(`${what} holds half of a surrogate pair`)
  return value
}

function flag(value: boolean, what: string): boolean {
  if (typeof value !== 'boolean') throw new TypeError(`${what} must be a boolean`)
  return value
}

function uint32(value: number, what: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new TypeError(`${what} must be a whole number from 0 to 4294967295`)
  }
  return value
}

function uint64(value: bigint, what: string): bigint {
  if (typeof value !== 'bigint' || value < 0n || value > 0xffff_ffff_ffff_ffffn) {
    throw new TypeError(`${what} must be a whole number from 0 to 18446744073709551615, as a bigint`)
  }
  return value
}

// ─── Out ──────────────────────────────────────────────────────────────────────

type Body = NonNullable<MessageInitShape<typeof pb.EnvelopeSchema>['body']>

const ENCODERS: { readonly [T in Frame['frame']]: (frame: Extract<Frame, { frame: T }>) => Body } = {
  SessionStartFrame: (f) => ({
    case: 'sessionStart',
    value: {
      turnId: uint64(f.turnId, 'turnId'),
      sessionId: text(f.sessionId, 'sessionId'),
      init: writeJson(f.init, 'init'),
      wireVersion: uint32(f.wireVersion, 'wireVersion'),
      capabilities: [...f.capabilities]
        .map((capability) => named(CAPABILITY_TO_PB, capability, 'a capability'))
        .sort((a, b) => a - b) as pb.Capability[],
    },
  }),
  UserMessageFrame: (f) => ({
    case: 'userMessage',
    value: { turnId: uint64(f.turnId, 'turnId'), text: text(f.text, 'text'), languageTag: text(f.language, 'language') },
  }),
  UserIdleFrame: (f) => ({
    case: 'userIdle',
    value: { turnId: uint64(f.turnId, 'turnId'), level: uint32(f.level, 'level'), idleMs: uint32(f.idleMs, 'idleMs') },
  }),
  InterruptionFrame: (f) => ({ case: 'interruption', value: { throughTurn: uint64(f.throughTurn, 'throughTurn') } }),
  FinalizeFrame: (f) => ({
    case: 'finalize',
    value: { speechId: uint64(f.speechId, 'speechId'), heardText: text(f.heardText, 'heardText') },
  }),
  SpeechStartFrame: (f) => ({
    case: 'speechStart',
    value: { speechId: uint64(f.speechId, 'speechId'), turnId: uint64(f.turnId, 'turnId') },
  }),
  SpeechChunkFrame: (f) => ({
    case: 'speechChunk',
    value: { speechId: uint64(f.speechId, 'speechId'), text: text(f.text, 'text') },
  }),
  SpeechEndFrame: (f) => ({ case: 'speechEnd', value: { speechId: uint64(f.speechId, 'speechId') } }),
  SpeechCancelFrame: (f) => ({ case: 'speechCancel', value: { speechId: uint64(f.speechId, 'speechId') } }),
  TurnStepFrame: (f) => {
    const step = create(pb.TurnStepSchema, {
      turnId: uint64(f.turnId, 'turnId'),
      kind: text(f.kind, 'kind'),
      name: text(f.name, 'name'),
      provider: text(f.provider, 'provider'),
      startMs: uint32(f.startMs, 'startMs'),
      durationMs: uint32(f.durationMs, 'durationMs'),
    })
    if (f.firstOutputMs !== null) step.firstOutputMs = uint32(f.firstOutputMs, 'firstOutputMs')
    // The library writes a map in the order of the object's keys, and JavaScript puts keys that look
    // like numbers first. Python sorts by the bytes of the key. `counts` is the last field of the
    // message, and what is unknown is written after the known fields, as it is.
    step.$unknown = countEntries(f.counts).map((data) => ({
      no: pb.TurnStepSchema.field.counts.number,
      wireType: WireType.LengthDelimited,
      data,
    }))
    return { case: 'turnStep', value: step }
  },
  ConfigureFrame: (f) => ({
    case: 'request',
    value: { requestId: uint64(f.requestId, 'requestId'), op: { case: 'configure', value: configToPb(f.config) } },
  }),
  ResponseFrame: (f) => ({
    case: 'response',
    value: {
      requestId: uint64(f.requestId, 'requestId'),
      status: flag(f.accepted, 'accepted') ? pb.Status.ACCEPTED : pb.Status.REJECTED,
      detail: text(f.detail, 'detail'),
      code: f.code === null ? pb.ErrorCode.UNSPECIFIED : (named(CODE_TO_PB, f.code, 'code') as pb.ErrorCode),
    },
  }),
  RTVIFrame: (f) => ({
    case: 'rtvi',
    value: {
      type: named(RTVI_TO_PB, f.type, 'the RTVI type') as pb.RTVIType,
      data: writeJson(f.data, 'data'),
      ...(f.id === null ? {} : { id: text(f.id, 'id') }),
      ...(f.turnId === null ? {} : { turnId: uint64(f.turnId, 'turnId') }),
    },
  }),
  EndFrame: () => ({ case: 'end', value: {} }),
  CancelFrame: (f) => ({ case: 'cancel', value: { reason: f.reason === null ? '' : text(f.reason, 'reason') } }),
  ErrorFrame: (f) => ({
    case: 'error',
    value: {
      code: named(CODE_TO_PB, f.code, 'code') as pb.ErrorCode,
      message: text(f.message, 'message'),
      fatal: flag(f.fatal, 'fatal'),
    },
  }),
}

/**
 * The entries of the `counts` map, each with its length in front, in the order of Python's protobuf
 * library: by the bytes of the name, but a name comes after the longer ones that start with it. An end
 * of 0xff, which no UTF-8 text holds, sorts them that way.
 */
function countEntries(counts: Readonly<Record<string, bigint>>): Uint8Array[] {
  return Object.entries(counts)
    .map(([key, value]) => {
      const name = Buffer.from(text(key, 'a name in counts'))
      return { name, sortBy: Buffer.concat([name, Buffer.of(0xff)]), count: uint64(value, `counts[${pyRepr(key)}]`) }
    })
    .sort((a, b) => Buffer.compare(a.sortBy, b.sortBy))
    .map(({ name, count }) => {
      const entry = new BinaryWriter()
      entry.tag(1, WireType.LengthDelimited).bytes(name)
      entry.tag(2, WireType.Varint).uint64(count)
      return new BinaryWriter().bytes(entry.finish()).finish()
    })
}

/** What is neither null nor undefined, so that the wire leaves the rest out. */
function set<T, K extends string, V>(value: T | null | undefined, key: K, write: (value: T) => V): { [P in K]?: V } {
  return value === null || value === undefined ? {} : ({ [key]: write(value) } as { [P in K]: V })
}

function configToPb(config: Config): MessageInitShape<typeof pb.ConfigSchema> {
  if (typeof config !== 'object' || config === null) throw new TypeError('config must be an object')
  // The deprecated fields never go out: a voice is its id, a language its tag.
  return {
    ...set(config.tts, 'tts', (tts) => ({
      ...set(tts.voice, 'voiceId', (voice) => text(voice, 'tts.voice')),
      ...set(tts.language, 'languageTag', (language) => text(language, 'tts.language')),
    })),
    ...set(config.stt, 'stt', (stt) => ({
      ...set(stt.languages, 'languages', (languages) => {
        if (!Array.isArray(languages)) throw new TypeError('stt.languages must be a list')
        return languages.map((language: string) => text(language, 'stt.languages'))
      }),
      ...set(stt.patience, 'patience', (patience) => uint32(patience, 'stt.patience')),
      ...set(stt.model, 'model', (model) => text(model, 'stt.model')),
    })),
    ...set(config.idle, 'idle', (idle) => set(idle.timeoutMs, 'timeoutMs', (ms) => uint32(ms, 'idle.timeoutMs'))),
    ...set(config.ack, 'ack', (ack) => set(ack.enabled, 'enabled', (on) => flag(on, 'ack.enabled'))),
    ...set(config.redial, 'redial', (redial) => set(redial.enabled, 'enabled', (on) => flag(on, 'redial.enabled'))),
    ...set(config.late, 'late', (late) => ({
      ...set(late.enabled, 'enabled', (on) => flag(on, 'late.enabled')),
      ...set(late.afterMs, 'afterMs', (ms) => uint32(ms, 'late.afterMs')),
      ...set(late.text, 'text', (line) => text(line, 'late.text')),
    })),
  }
}

// ─── In ───────────────────────────────────────────────────────────────────────

type Known = Exclude<pb.Envelope['body'], { case: undefined }>
type BodyName = Known['case']

const DECODERS: { readonly [T in BodyName]: (message: Extract<Known, { case: T }>['value']) => Frame } = {
  sessionStart: (m) =>
    new SessionStartFrame({
      sessionId: m.sessionId,
      turnId: m.turnId,
      init: m.init === '' ? {} : readJson(m.init, 'init'),
      initJson: m.init === '' ? '{}' : m.init,
      wireVersion: m.wireVersion,
      // One that a newer Voqalize added is one this version cannot use: it is dropped, not refused.
      capabilities: new Set(m.capabilities.flatMap((number) => CAPABILITY_FROM_PB.get(number) ?? [])),
    }),
  userMessage: (m) => new UserMessageFrame({ turnId: m.turnId, text: m.text, language: m.languageTag }),
  userIdle: (m) => new UserIdleFrame({ turnId: m.turnId, level: m.level, idleMs: m.idleMs }),
  interruption: (m) => new InterruptionFrame({ throughTurn: m.throughTurn }),
  finalize: (m) => new FinalizeFrame({ speechId: m.speechId, heardText: m.heardText }),
  speechStart: (m) => new SpeechStartFrame({ speechId: m.speechId, turnId: m.turnId }),
  speechChunk: (m) => new SpeechChunkFrame({ speechId: m.speechId, text: m.text }),
  speechEnd: (m) => new SpeechEndFrame({ speechId: m.speechId }),
  speechCancel: (m) => new SpeechCancelFrame({ speechId: m.speechId }),
  turnStep: (m) =>
    new TurnStepFrame({
      turnId: m.turnId,
      kind: m.kind,
      name: m.name,
      provider: m.provider,
      startMs: m.startMs,
      durationMs: m.durationMs,
      firstOutputMs: m.firstOutputMs,
      counts: m.counts,
    }),
  request: (m) => {
    if (m.op.case === undefined) throw new MalformedFrameError('Request names no op this build has a decoder for.')
    return new ConfigureFrame({ requestId: m.requestId, config: configFromPb(m.op.value) })
  },
  response: (m) =>
    new ResponseFrame({
      requestId: m.requestId,
      accepted: m.status === pb.Status.ACCEPTED,
      detail: m.detail,
      code: m.code === pb.ErrorCode.UNSPECIFIED ? null : codeFromPb(m.code),
    }),
  rtvi: (m) => {
    const type = RTVI_FROM_PB.get(m.type)
    if (type === undefined) throw new MalformedFrameError(`RTVI type ${m.type} is not one this build carries.`)
    return new RTVIFrame({ type, data: m.data === '' ? null : readJson(m.data, 'data'), id: m.id, turnId: m.turnId })
  },
  end: () => new EndFrame(),
  cancel: (m) => new CancelFrame({ reason: m.reason === '' ? null : m.reason }),
  error: (m) => new ErrorFrame({ code: codeFromPb(m.code), message: m.message, fatal: m.fatal }),
}

/** The string field, else the deprecated number, else null. A number without a name is refused, as in Python. */
function nameOf(string: string | undefined, number: number | undefined, names: ReadonlyMap<number, string>): string | null {
  if (string !== undefined) return string
  if (number === undefined) return null
  const name = names.get(number)
  if (name === undefined) throw new MalformedFrameError(`${number} is not a voice or language this build knows.`)
  return name
}

/** Every field has a value here: what was not on the wire is null. */
function configFromPb(m: pb.Config): Config {
  // A brain on an older SDK names one language in a deprecated field.
  const single = m.stt ? nameOf(m.stt.languageTag, m.stt.language, LANGUAGES) : null
  const config = {
    tts: m.tts
      ? { voice: nameOf(m.tts.voiceId, m.tts.voice, VOICES), language: nameOf(m.tts.languageTag, m.tts.language, LANGUAGES) }
      : null,
    stt: m.stt
      ? {
          languages: m.stt.languages.length > 0 || single === null ? m.stt.languages : [single],
          patience: m.stt.patience ?? null,
          model: m.stt.model ?? null,
        }
      : null,
    idle: m.idle ? { timeoutMs: m.idle.timeoutMs ?? null } : null,
    ack: m.ack ? { enabled: m.ack.enabled ?? null } : null,
    redial: m.redial ? { enabled: m.redial.enabled ?? null } : null,
    late: m.late
      ? { enabled: m.late.enabled ?? null, afterMs: m.late.afterMs ?? null, text: m.late.text ?? null }
      : null,
  }
  // Python's config classes check themselves, so a config that breaks a rule does not decode there either.
  checkConfig(config)
  return config
}

// ─── The serializer ───────────────────────────────────────────────────────────

/** What went wrong. Only of an error: anything else thrown may be a value. */
const because = (error: unknown): string => (isA(error, Error) ? errorMessage(error) : 'unknown error')

/**
 * Turns frames into the bytes of the wire, and back. It keeps no state: one is enough. `init` and
 * `data` may have at most 2,000 arrays and objects inside each other; more is a `MalformedFrameError`.
 */
export class WireSerializer {
  /**
   * The bytes of a frame. Throws `UnsupportedFrameError` for a value that is not a frame, and
   * `MalformedFrameError` for a frame that holds something the wire cannot carry.
   */
  serialize(frame: Frame): Uint8Array {
    // A caller without types can pass anything.
    const name: unknown = (frame as Frame | null | undefined)?.frame
    if (typeof name !== 'string' || !Object.hasOwn(ENCODERS, name)) {
      throw new UnsupportedFrameError(`No encoder registered for frame type ${String(name)}.`)
    }
    try {
      const encode = ENCODERS[frame.frame] as (frame: Frame) => Body
      return toBinary(pb.EnvelopeSchema, create(pb.EnvelopeSchema, { body: encode(frame) }))
    } catch (error) {
      throw new MalformedFrameError(`${name} cannot be sent: ${because(error)}`)
    }
  }

  /** The frame in these bytes. Throws `MalformedFrameError` when they are not a frame it knows. */
  deserialize(data: Uint8Array): Frame {
    const frame = this.#decode(data)
    if (frame === null) throw new MalformedFrameError('Envelope has no body set.')
    return frame
  }

  /**
   * The same, but null for a kind of frame this version does not know, so that a newer Voqalize can
   * add one. Bytes that are no frame at all still throw.
   */
  deserializeMessage(data: Uint8Array): Frame | null {
    const frame = this.#decode(data)
    if (frame === null) log.warning('wire: envelope with no known body (newer peer?); skipping')
    return frame
  }

  #decode(data: Uint8Array): Frame | null {
    if (!(data instanceof Uint8Array)) throw new MalformedFrameError(`WireSerializer is binary; got ${typeof data} input.`)
    let body: pb.Envelope['body']
    try {
      ;({ body } = readEnvelope(data))
    } catch (error) {
      throw new MalformedFrameError(`Envelope parse failed: ${because(error)}`)
    }
    if (body.case === undefined) return null
    try {
      const decode = DECODERS[body.case] as (message: Known['value']) => Frame
      return decode(body.value)
    } catch (error) {
      const name = body.case.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)
      const wrong = new MalformedFrameError(`Decoder for '${name}' failed: ${because(error)}`)
      // In a start, `init` is all that can be wrong here.
      throw body.case === 'sessionStart' ? refusedInit(wrong) : wrong
    }
  }
}
