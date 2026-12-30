/**
 * Ports wire/test_catalog_matches_proto.py. Node has no `Voice` and `Language` enums, so what Python
 * checks between its enums and the proto is checked here between the codec and the proto: every number
 * that an older brain may send decodes to its id or tag.
 */
import { create, getOption, toBinary, type DescEnumValue, type MessageInitShape } from '@bufbuild/protobuf'
import { expect, test } from 'vitest'
import * as pb from '../../src/wire/gen/voqalize/frames/frames_pb.ts'
import { WireSerializer, type Config } from '../../src/wire/index.ts'

const voices = pb.VoiceSchema.values.filter((value) => value.number !== 0)
const languages = pb.LanguageSchema.values.filter((value) => value.number !== 0)
const voiceId = (value: DescEnumValue): string => getOption(value, pb.voice_id)

function decoded(configure: MessageInitShape<typeof pb.ConfigSchema>): Config {
  const envelope = create(pb.EnvelopeSchema, {
    body: { case: 'request', value: { requestId: 1n, op: { case: 'configure', value: configure } } },
  })
  const frame = new WireSerializer().deserialize(toBinary(pb.EnvelopeSchema, envelope))
  return frame.frame === 'ConfigureFrame' ? frame.config : expect.fail(frame.frame)
}

test('every language number decodes to its tag, on both legs', () => {
  expect(languages).toHaveLength(23)
  for (const value of languages) {
    const language = value.number as pb.Language
    const config = decoded({ tts: { language }, stt: { language } })
    expect(config.tts?.language).toBe(getOption(value, pb.iso_code))
    expect(config.stt?.languages).toEqual([getOption(value, pb.iso_code)])
  }
})

test('every proto language carries an iso code', () => {
  expect(languages.filter((value) => !getOption(value, pb.iso_code)).map((value) => value.name)).toEqual([])
})

test('every voice number decodes to its Aurivox id', () => {
  const aurivox = voices.filter((value) => value.name.startsWith('VOICE_AURIVOX_'))
  expect(aurivox.length).toBeGreaterThan(30)
  for (const value of aurivox) {
    expect(decoded({ tts: { voice: value.number as pb.Voice } }).tts?.voice).toBe(voiceId(value))
  }
})

test('every voice number has its Aurivox alias', () => {
  for (const [number, values] of Map.groupBy(voices, (value) => value.number)) {
    expect(values, String(number)).toHaveLength(2)
    const [omni, auri] = values as [DescEnumValue, DescEnumValue]
    expect(omni.name).toMatch(/^VOICE_OMNIVOICE_/)
    expect(auri.name).toBe(omni.name.replace('VOICE_OMNIVOICE_', 'VOICE_AURIVOX_'))
    expect(omni.deprecated).toBe(true)
    expect(voiceId(auri)).toBe(`aurivox-1/${omni.name.replace('VOICE_OMNIVOICE_', '').toLowerCase()}`)
  }
})

test('every proto voice carries a voice id', () => {
  expect(voices.filter((value) => !voiceId(value)).map((value) => value.name)).toEqual([])
})

test('a voice id names the engine that serves it', () => {
  for (const value of voices) expect(voiceId(value), value.name).toMatch(/^[^/]+\/.+$/)
})
