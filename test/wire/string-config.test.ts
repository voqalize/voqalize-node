/**
 * Port of `wire/test_string_config.py`: a voice and a language are strings.
 *
 * Node has no `Voice` and `Language` enum, so `catalog_members_travel_on_the_enum_fields` has
 * nothing to send (approved: `configure_language_enum_both_legs` in `parity/differs.yaml`), and a
 * member that stays a member cannot be tested. Reading the enum fields is.
 */
import { create, fromBinary, fromJsonString, toBinary, type MessageInitShape } from '@bufbuild/protobuf'
import { expect, test } from 'vitest'
import { ConfigError } from '../../src/index.ts'
import { checkConfig } from '../../src/internal/config-rules.ts'
import * as pb from '../../src/wire/gen/voqalize/frames/frames_pb.ts'
import {
  Capability,
  ConfigureFrame,
  ErrorCode,
  ErrorFrame,
  ResponseFrame,
  WireSerializer,
  type Config,
} from '../../src/wire/index.ts'

const wire = new WireSerializer()
type Body = NonNullable<MessageInitShape<typeof pb.EnvelopeSchema>['body']>
const envelope = (body: Body) => toBinary(pb.EnvelopeSchema, create(pb.EnvelopeSchema, { body }))

const numbers = (schema: { readonly fields: readonly { readonly name: string; readonly number: number }[] }) =>
  Object.fromEntries(schema.fields.map((field) => [field.name, field.number]))

test('the field numbers are the contract', () => {
  expect(numbers(pb.TtsConfigSchema)).toEqual({ voice: 1, language: 2, voice_id: 3, language_tag: 4 })
  expect(numbers(pb.SttConfigSchema)).toEqual({ language: 1, patience: 2, language_tag: 3, model: 4, languages: 6 })
  expect(pb.ErrorCode).toMatchObject({
    UNSUPPORTED_VOICE: 6, UNSUPPORTED_LANGUAGE: 7, INVALID_REQUEST: 8, UNSUPPORTED_MODEL: 9, UNSUPPORTED_FIELD: 10,
  })
  expect(numbers(pb.UserMessageSchema)['language_tag']).toBe(3)
  expect(numbers(pb.ResponseSchema)['code']).toBe(4)
  expect(pb.Capability.STRING_CONFIG).toBe(2)
})

test('the enum fields are marked deprecated', () => {
  const deprecated = (schema: typeof pb.TtsConfigSchema | typeof pb.SttConfigSchema) =>
    schema.fields.filter((field) => field.deprecated).map((field) => field.name)
  expect(deprecated(pb.TtsConfigSchema)).toEqual(['voice', 'language'])
  expect(deprecated(pb.SttConfigSchema).sort()).toEqual(['language', 'language_tag'])
})

test('JSON written before the strings still names the enums', () => {
  const old = fromJsonString(
    pb.ConfigSchema,
    '{"tts": {"voice": "VOICE_OMNIVOICE_GAURI", "language": "LANGUAGE_HI"}, "stt": {"language": "LANGUAGE_HI"}}',
  )
  expect(old.tts).toMatchObject({ voice: pb.Voice.OMNIVOICE_GAURI, language: pb.Language.HI })
  expect(old.stt?.language).toBe(pb.Language.HI)
  expect(old.tts?.voiceId).toBeUndefined()
  const now = fromJsonString(
    pb.ConfigSchema,
    '{"tts": {"voice_id": "gemini/kore", "language_tag": "en-IN"}, "stt": {"language_tag": "ta"}}',
  )
  expect([now.tts?.voiceId, now.tts?.languageTag, now.stt?.languageTag]).toEqual(['gemini/kore', 'en-IN', 'ta'])
})

test('strings travel on the string fields', () => {
  const config = { tts: { voice: 'gemini/kore', language: 'en-IN' }, stt: { languages: ['ta'] } }
  const { body } = fromBinary(pb.EnvelopeSchema, wire.serialize(new ConfigureFrame({ requestId: 1n, config })))
  if (body.case !== 'request' || body.value.op.case !== 'configure') return expect.fail('not a configure')
  const { tts, stt } = body.value.op.value
  expect([tts?.voiceId, tts?.languageTag, stt?.languages]).toEqual(['gemini/kore', 'en-IN', ['ta']])
  expect([tts?.voice, tts?.language, stt?.language, stt?.languageTag]).toEqual([undefined, undefined, undefined, undefined])
})

test.each<Config>([
  { tts: { voice: 'gemini/kore', language: 'en-IN' }, stt: { languages: ['ta'] } },
  { tts: { voice: 'aurivox-1/emily', language: 'en' }, stt: { languages: ['en'] } },
  { tts: { voice: 'omnivoice/gauri' } },
])('a config comes back as it was written: %j', (config) => {
  const out = wire.deserialize(wire.serialize(new ConfigureFrame({ requestId: 1n, config }))) as ConfigureFrame
  expect(out.config).toMatchObject(config)
})

test('bytes from a brain that knows only the enums can still be read', () => {
  const configure = {
    tts: { voice: pb.Voice.OMNIVOICE_GAURAV, language: pb.Language.TA }, stt: { language: pb.Language.TA },
  }
  const bytes = envelope({ case: 'request', value: { requestId: 1n, op: { case: 'configure', value: configure } } })
  const out = wire.deserialize(bytes) as ConfigureFrame
  expect(out.config).toMatchObject({ tts: { voice: 'aurivox-1/gaurav', language: 'ta' }, stt: { languages: ['ta'] } })
})

test.each<Config>([{ tts: { voice: '' } }, { tts: { language: '  ' } }, { stt: { languages: [''] } }])(
  'an empty name is refused: %j',
  (config) => {
    expect(() => checkConfig(config)).toThrow(ConfigError)
    expect(() => checkConfig(config)).toThrow(/empty string/)
  },
)

test('the two sides of a language must both be named', () => {
  expect(() => checkConfig({ tts: { language: 'hi' } })).toThrow(/tts\.language but not stt\.language/)
  checkConfig({ tts: { language: 'hi' }, stt: { languages: ['as'] } })
})

test('the capability for strings can be read', () => {
  const capabilities = [pb.Capability.SPEECH_CANCEL, pb.Capability.STRING_CONFIG]
  expect(wire.deserialize(envelope({ case: 'sessionStart', value: { capabilities } })))
    .toMatchObject({ capabilities: new Set([Capability.SPEECH_CANCEL, Capability.STRING_CONFIG]) })
})

const REFUSALS = [ErrorCode.UNSUPPORTED_VOICE, ErrorCode.UNSUPPORTED_LANGUAGE, ErrorCode.INVALID_REQUEST]

test.each(REFUSALS)('a refusal carries its code: %s', (code) => {
  const frame = new ResponseFrame({ requestId: 7n, accepted: false, detail: 'no such voice', code })
  expect(wire.deserialize(wire.serialize(frame))).toEqual(frame)
})

test('an answer without a code reads as null', () => {
  const frame = new ResponseFrame({ requestId: 7n, accepted: false, detail: 'refused' })
  expect(wire.deserialize(wire.serialize(frame))).toMatchObject({ code: null })
})

test('the code of an answer that this version does not know reads as unknown', () => {
  const bytes = envelope({ case: 'response', value: { requestId: 7n, status: pb.Status.REJECTED, code: 99 as pb.ErrorCode } })
  expect(wire.deserialize(bytes)).toMatchObject({ code: ErrorCode.UNKNOWN })
})

test.each([0, 99])('error code %d reads as unknown, not as internal', (number) => {
  const bytes = envelope({ case: 'error', value: { code: number as pb.ErrorCode, message: 'something new' } })
  expect(wire.deserialize(bytes)).toMatchObject({ code: ErrorCode.UNKNOWN })
})

test.each(REFUSALS)('an error of the caller comes through: %s', (code) => {
  const frame = new ErrorFrame({ code, message: 'voice not found', fatal: false })
  expect(wire.deserialize(wire.serialize(frame))).toEqual(frame)
})
