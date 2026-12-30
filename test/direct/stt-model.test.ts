/**
 * Port of `direct/test_stt_model.py`: a caller who moves between languages. The brain names every
 * language, the main one first, and Voqalize says in which one each turn was heard.
 *
 * Node has only `languages`: Python's deprecated `stt.language` is left out, so
 * `language_is_the_primary_one` and the spellings of `only_languages_goes_out` have nothing to test.
 */
import { create, fromBinary, toBinary, type MessageInitShape } from '@bufbuild/protobuf'
import { expect, test } from 'vitest'
import type { TurnObs } from '../../src/conformance/driver.ts'
import { Brain, ConfigError, SpeechChunk, SpeechEnd, SpeechStart, type Session, type UserMessage } from '../../src/index.ts'
import { checkConfig } from '../../src/internal/config-rules.ts'
import type { Config } from '../../src/wire/config.ts'
import { ConfigureFrame, ResponseFrame, UserMessageFrame, type Frame } from '../../src/wire/frames.ts'
import * as pb from '../../src/wire/gen/voqalize/frames/frames_pb.ts'
import { ErrorCode, WireSerializer } from '../../src/wire/index.ts'
import { ofKind } from '../support/adapter.ts'
import { FakeVoqalize } from '../support/voqalize.ts'

const MULTI: Config = { stt: { model: 'audira-multi', languages: ['hi', 'en'] }, tts: { language: 'hi' } }
const wire = new WireSerializer()

class MultilingualBrain extends Brain {
  override async onSessionStart(session: Session) {
    await session.configure(MULTI)
  }
  override async *onUserMessage(_session: Session, msg: UserMessage) {
    yield new SpeechStart()
    yield new SpeechChunk(`heard=${msg.language ?? '-'}`)
    yield new SpeechEnd()
  }
}

class Accepting extends FakeVoqalize {
  override other(frame: Frame): void {
    if (frame.frame === 'ConfigureFrame') this.call.runner.enqueueInbound(new ResponseFrame({ requestId: frame.requestId }))
  }
}

const spoken = (turn: TurnObs): string => turn.units.flatMap((unit) => unit.texts).join('')

test('model and languages reach Voqalize, and each turn says its language', async () => {
  const voqalize = new Accepting(new MultilingualBrain())
  await voqalize.startSession()
  expect(spoken(await voqalize.userSays('haan, balance batao', 0, 'hi'))).toBe('heard=hi')
  expect(spoken(await voqalize.userSays('and my last payment?', 0, 'en'))).toBe('heard=en')
  expect(spoken(await voqalize.userSays('hm'))).toBe('heard=-')
  expect(ofKind(voqalize.log, 'ConfigureFrame').map((frame) => frame.config)).toEqual([MULTI])
})

test('the fields survive the wire', () => {
  const back = wire.deserialize(wire.serialize(new ConfigureFrame({ requestId: 7n, config: MULTI })))
  expect(back).toMatchObject({ frame: 'ConfigureFrame', config: MULTI })
  const heard = new UserMessageFrame({ turnId: 3n, text: 'namaste', language: 'hi' })
  expect(wire.deserialize(wire.serialize(heard))).toEqual(heard)
})

test('only languages goes out', () => {
  const frame = new ConfigureFrame({ requestId: 1n, config: { stt: { languages: ['ta'] }, tts: { language: 'ta' } } })
  const { body } = fromBinary(pb.EnvelopeSchema, wire.serialize(frame))
  if (body.case !== 'request' || body.value.op.case !== 'configure') return expect.fail('not a configure')
  const { stt } = body.value.op.value
  expect([stt?.languages, stt?.language, stt?.languageTag]).toEqual([['ta'], undefined, undefined])
})

test.each<MessageInitShape<typeof pb.SttConfigSchema>>([{ languageTag: 'ta' }, { language: pb.Language.TA }])(
  'a brain on an older SDK is read as a list of one: %j',
  (stt) => {
    const configure = { stt, tts: { languageTag: 'ta' } }
    const bytes = toBinary(pb.EnvelopeSchema, create(pb.EnvelopeSchema, {
      body: { case: 'request', value: { requestId: 1n, op: { case: 'configure', value: configure } } },
    }))
    expect(wire.deserialize(bytes)).toMatchObject({ config: { stt: { languages: ['ta'] } } })
  },
)

test('the list goes together with the language that is spoken', () => {
  expect(() => checkConfig({ stt: { model: 'audira-multi', languages: ['hi', 'en'] } }))
    .toThrow(/sets stt\.language but not tts\.language/)
})

test('a string is not a list', () => {
  expect(() => checkConfig({ stt: { languages: 'hi' as never }, tts: { language: 'hi' } })).toThrow(ConfigError)
  expect(() => checkConfig({ stt: { languages: 'hi' as never }, tts: { language: 'hi' } })).toThrow(/takes a list/)
})

test.each([{ model: '' }, { model: '  ' }, { languages: ['hi', ''] }])('an empty name is refused: %j', (stt) => {
  expect(() => checkConfig({ stt })).toThrow(/empty string/)
})

test('a model alone names no language', () => {
  checkConfig({ stt: { model: 'audira' } })
})

test('a field newer than Voqalize has its own code', () => {
  expect(ErrorCode.UNSUPPORTED_FIELD).toBe('unsupported_field')
  expect(pb.ErrorCode.UNSUPPORTED_FIELD).toBe(10)
})
