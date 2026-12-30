/**
 * THROWAWAY. A codec good enough to try the wire runner on, and to drive the throwaway session.
 * It is not the SDK's: `src/wire/codec.ts` is written in phase 1, with its own tests. Delete this
 * file when the runner tests can use the real one.
 */
import { create, fromBinary, getOption, toBinary, type MessageInitShape } from '@bufbuild/protobuf'
import * as pb from '../../../src/wire/gen/voqalize/frames/frames_pb.ts'
import { compareCodePoints, parseJson, toPlain } from '../lossless.ts'
import type { Capability, Config, ErrorCode, Frame, RTVIType, WireCodec } from '../scripted/sdk.ts'

type Body = NonNullable<MessageInitShape<typeof pb.EnvelopeSchema>['body']>

/** `SPEECH_CANCEL` <-> `speech_cancel`; the zero value is not a name. */
function names<T extends string, N extends number>(values: Record<string, N>, prefix = '', dash = false) {
  const toNumber = new Map<string, N>()
  const toName = new Map<number, T>()
  for (const [key, number] of Object.entries(values)) {
    if (number === 0) continue
    const name = key.replace(prefix, '').toLowerCase()
    toNumber.set(dash ? name.replaceAll('_', '-') : name, number)
    toName.set(number, (dash ? name.replaceAll('_', '-') : name) as T)
  }
  return { toNumber, toName }
}
const capabilities = names<Capability, pb.Capability>(pb.Capability)
const codes = names<ErrorCode, pb.ErrorCode>(pb.ErrorCode)
const rtviTypes = names<RTVIType, pb.RTVIType>(pb.RTVIType, 'RTVI_TYPE_', true)

const voices = new Map(
  pb.VoiceSchema.values.filter((v) => v.name.startsWith('VOICE_AURIVOX_')).map((v) => [v.number, getOption(v, pb.voice_id)]),
)
const languages = new Map(pb.LanguageSchema.values.filter((v) => v.number !== 0).map((v) => [v.number, getOption(v, pb.iso_code)]))

const readJson = (text: string): unknown => toPlain(parseJson(text))
const present = <T>(v: T | null | undefined): v is T => v !== null && v !== undefined
/** Drops what is not set, so the wire leaves it out. */
const only = <T extends object>(fields: { [K in keyof T]: T[K] | null | undefined }): T =>
  Object.fromEntries(Object.entries(fields).filter(([, v]) => present(v))) as T

function body(f: Frame): Body {
  switch (f.frame) {
    case 'SessionStartFrame':
      return {
        case: 'sessionStart',
        value: {
          sessionId: f.sessionId,
          turnId: f.turnId,
          init: JSON.stringify(f.init),
          wireVersion: f.wireVersion,
          capabilities: [...f.capabilities].map((c) => capabilities.toNumber.get(c)!).sort((a, b) => Number(a) - Number(b)),
        },
      }
    case 'UserMessageFrame':
      return { case: 'userMessage', value: { turnId: f.turnId, text: f.text, languageTag: f.language } }
    case 'UserIdleFrame':
      return { case: 'userIdle', value: { turnId: f.turnId, level: f.level, idleMs: f.idleMs } }
    case 'InterruptionFrame':
      return { case: 'interruption', value: { throughTurn: f.throughTurn } }
    case 'FinalizeFrame':
      return { case: 'finalize', value: { speechId: f.speechId, heardText: f.heardText } }
    case 'ResponseFrame':
      return {
        case: 'response',
        value: {
          requestId: f.requestId,
          status: f.accepted ? pb.Status.ACCEPTED : pb.Status.REJECTED,
          detail: f.detail,
          code: f.code === null ? 0 : (codes.toNumber.get(f.code) ?? 0),
        },
      }
    case 'SpeechStartFrame':
      return { case: 'speechStart', value: { speechId: f.speechId, turnId: f.turnId } }
    case 'SpeechChunkFrame':
      return { case: 'speechChunk', value: { speechId: f.speechId, text: f.text } }
    case 'SpeechEndFrame':
      return { case: 'speechEnd', value: { speechId: f.speechId } }
    case 'SpeechCancelFrame':
      return { case: 'speechCancel', value: { speechId: f.speechId } }
    case 'TurnStepFrame': {
      const { frame: _, counts, firstOutputMs, ...rest } = f
      const sorted = Object.entries(counts).sort(([a], [b]) => compareCodePoints(a, b))
      return { case: 'turnStep', value: { ...rest, ...only({ firstOutputMs }), counts: Object.fromEntries(sorted) } }
    }
    case 'ConfigureFrame':
      return { case: 'request', value: { requestId: f.requestId, op: { case: 'configure', value: config(f.config) } } }
    case 'RTVIFrame':
      return {
        case: 'rtvi',
        value: {
          type: rtviTypes.toNumber.get(f.type)!,
          data: JSON.stringify(f.data),
          ...only({ id: f.id, turnId: f.turnId }),
        },
      }
    case 'EndFrame':
      return { case: 'end', value: {} }
    case 'CancelFrame':
      return { case: 'cancel', value: { reason: f.reason ?? '' } }
    case 'ErrorFrame':
      return { case: 'error', value: { code: codes.toNumber.get(f.code) ?? 0, message: f.message, fatal: f.fatal } }
  }
}

function config(c: Config): MessageInitShape<typeof pb.ConfigSchema> {
  return only({
    tts: c.tts && only({ voiceId: c.tts.voice, languageTag: c.tts.language }),
    stt: c.stt && { languages: [...(c.stt.languages ?? [])], ...only({ patience: c.stt.patience, model: c.stt.model }) },
    idle: c.idle && only({ timeoutMs: c.idle.timeoutMs }),
    ack: c.ack && only({ enabled: c.ack.enabled }),
    redial: c.redial && only({ enabled: c.redial.enabled }),
    late: c.late && only({ enabled: c.late.enabled, afterMs: c.late.afterMs, text: c.late.text }),
  })
}

const looked = <K, V>(table: Map<K, V>, key: K | undefined, what: string): V | null => {
  if (key === undefined) return null
  const found = table.get(key)
  if (found === undefined) throw new Error(`unknown ${what} ${String(key)}`)
  return found
}

function readConfig(c: pb.Config): Config {
  const language = (m: pb.TtsConfig | pb.SttConfig): string | null =>
    m.languageTag ?? looked(languages, m.language, 'language')
  const stt = c.stt && language(c.stt)
  const out: Config = {
    tts: c.tts ? { voice: c.tts.voiceId ?? looked(voices, c.tts.voice, 'voice'), language: language(c.tts) } : null,
    stt: c.stt
      ? {
          model: c.stt.model ?? null,
          languages: c.stt.languages.length > 0 ? c.stt.languages : present(stt) ? [stt] : [],
          patience: c.stt.patience ?? null,
        }
      : null,
    idle: c.idle ? { timeoutMs: c.idle.timeoutMs ?? null } : null,
    ack: c.ack ? { enabled: c.ack.enabled ?? null } : null,
    redial: c.redial ? { enabled: c.redial.enabled ?? null } : null,
    late: c.late ? { enabled: c.late.enabled ?? null, afterMs: c.late.afterMs ?? null, text: c.late.text ?? null } : null,
  }
  if (present(out.tts?.language) !== (out.stt?.languages?.length ?? 0) > 0) throw new Error('a language on one leg only')
  return out
}

function decode(data: Uint8Array): Frame | null {
  const { body: b } = fromBinary(pb.EnvelopeSchema, data)
  switch (b.case) {
    case undefined:
      return null
    case 'sessionStart':
      return {
        frame: 'SessionStartFrame',
        sessionId: b.value.sessionId,
        turnId: b.value.turnId,
        init: b.value.init === '' ? {} : readJson(b.value.init),
        initJson: b.value.init === '' ? '{}' : b.value.init,
        wireVersion: b.value.wireVersion,
        capabilities: new Set(b.value.capabilities.map((c) => capabilities.toName.get(c)).filter(present)),
      }
    case 'userMessage':
      return { frame: 'UserMessageFrame', turnId: b.value.turnId, text: b.value.text, language: b.value.languageTag }
    case 'userIdle':
      return { frame: 'UserIdleFrame', turnId: b.value.turnId, level: b.value.level, idleMs: b.value.idleMs }
    case 'interruption':
      return { frame: 'InterruptionFrame', throughTurn: b.value.throughTurn }
    case 'finalize':
      return { frame: 'FinalizeFrame', speechId: b.value.speechId, heardText: b.value.heardText }
    case 'response':
      return {
        frame: 'ResponseFrame',
        requestId: b.value.requestId,
        accepted: b.value.status === pb.Status.ACCEPTED,
        detail: b.value.detail,
        code: b.value.code === 0 ? null : (codes.toName.get(b.value.code) ?? 'unknown'),
      }
    case 'speechStart':
      return { frame: 'SpeechStartFrame', speechId: b.value.speechId, turnId: b.value.turnId }
    case 'speechChunk':
      return { frame: 'SpeechChunkFrame', speechId: b.value.speechId, text: b.value.text }
    case 'speechEnd':
      return { frame: 'SpeechEndFrame', speechId: b.value.speechId }
    case 'speechCancel':
      return { frame: 'SpeechCancelFrame', speechId: b.value.speechId }
    case 'turnStep': {
      const { turnId, kind, name, provider, startMs, durationMs, firstOutputMs, counts } = b.value
      const step = { turnId, kind, name, provider, startMs, durationMs, firstOutputMs: firstOutputMs ?? null, counts }
      return { frame: 'TurnStepFrame', ...step }
    }
    case 'request':
      if (b.value.op.case === undefined) throw new Error('a request with no op')
      return { frame: 'ConfigureFrame', requestId: b.value.requestId, config: readConfig(b.value.op.value) }
    case 'rtvi': {
      const type = rtviTypes.toName.get(b.value.type)
      if (type === undefined) throw new Error(`unknown RTVI type ${b.value.type}`)
      const { data: text, id, turnId } = b.value
      return { frame: 'RTVIFrame', type, data: text === '' ? null : readJson(text), id: id ?? null, turnId: turnId ?? null }
    }
    case 'end':
      return { frame: 'EndFrame' }
    case 'cancel':
      return { frame: 'CancelFrame', reason: b.value.reason || null }
    case 'error':
      return { frame: 'ErrorFrame', code: codes.toName.get(b.value.code) ?? 'unknown', message: b.value.message, fatal: b.value.fatal }
  }
}

export const throwawayCodec: WireCodec = {
  encode: (frame) => toBinary(pb.EnvelopeSchema, create(pb.EnvelopeSchema, { body: body(frame) })),
  decode: (data) => {
    const frame = decode(data)
    if (frame === null) throw new Error('an envelope with no body we know')
    return frame
  },
  decodeLenient: decode,
}
