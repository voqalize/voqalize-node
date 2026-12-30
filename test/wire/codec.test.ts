/** What JavaScript would get wrong in the codec if nobody looked. The golden cases of the bench hold the rest. */
import { describe, expect, test } from 'vitest'
import { flat } from '../support/flat.ts'
import {
  CancelFrame, ConfigureFrame, ErrorFrame, MalformedFrameError, ResponseFrame, RTVIFrame, SessionStartFrame,
  SpeechChunkFrame, SpeechEndFrame, TurnStepFrame, UserIdleFrame, UserMessageFrame, WireSerializer, type Config, type Frame,
} from '../../src/wire/index.ts'

const serializer = new WireSerializer()
const roundTrip = (frame: Frame): Frame => serializer.deserialize(serializer.serialize(frame))
const refused = (frame: unknown): Error => {
  try {
    serializer.serialize(frame as Frame)
  } catch (error) {
    expect(error).toBeInstanceOf(MalformedFrameError)
    return error as Error
  }
  return expect.fail('it was sent')
}
/** An envelope with a session start whose `init` is this text. */
function withInit(init: string): Uint8Array {
  const body = Buffer.concat([Buffer.from([0x1a]), length(Buffer.byteLength(init)), Buffer.from(init)])
  return Buffer.concat([Buffer.from([0x0a]), length(body.length), body])
}
function length(value: number): Buffer {
  const bytes = []
  for (; value > 0x7f; value >>>= 7) bytes.push((value & 0x7f) | 0x80)
  return Buffer.from([...bytes, value])
}
const start = (init: string): SessionStartFrame => serializer.deserialize(withInit(init)) as SessionStartFrame

describe('counts', () => {
  const names = (counts: Record<string, bigint>): string[] => {
    const text = Buffer.from(serializer.serialize(new TurnStepFrame({ counts }))).toString('latin1')
    return [...text.matchAll(/\x42.\x0a(.)/gs)].map((entry) => {
      const at = entry.index + 4
      return Buffer.from(text.slice(at, at + entry[1]!.charCodeAt(0)), 'latin1').toString()
    })
  }
  test('are in the order that Python writes: that of their UTF-8 bytes, not that of an object or of UTF-16', () => {
    expect(names({ b: 1n, 10: 1n, 2: 1n, a: 1n, ab: 1n, B: 1n })).toEqual(['10', '2', 'B', 'ab', 'a', 'b'])
    // A name comes after the longer ones that start with it: so does Python, whose library sorts backwards.
    expect(names({ '': 1n, a: 1n, a_b: 1n, a_: 1n, aa: 1n, 'a\0': 1n })).toEqual(['a\0', 'a_b', 'a_', 'aa', 'a', ''])
    // In UTF-16 the emoji comes first.
    expect(names({ '\u{1f600}': 1n, '\uff5e': 1n })).toEqual(['\uff5e', '\u{1f600}'])
  })
  test('__proto__ is a name like any other, both ways', () => {
    const counts = JSON.parse('{"__proto__": 1}') as Record<string, never>
    const out = roundTrip(new TurnStepFrame({ counts: Object.fromEntries(Object.keys(counts).map((name) => [name, 5n])) }))
    expect(Object.entries((out as TurnStepFrame).counts)).toEqual([['__proto__', 5n]])
  })
  test('a zero and the largest count', () => {
    const counts = { none: 0n, most: 2n ** 64n - 1n, '': 1n }
    expect(roundTrip(new TurnStepFrame({ counts }))).toMatchObject({ counts })
  })
})

describe('init', () => {
  test('keeps the text as it came, with what a number cannot hold', () => {
    const text = '{ "b": 9007199254740993, "1": -0.0,\n "a": 1e16, "a": 2 }'
    expect(start(text)).toMatchObject({ initJson: text, init: { 1: -0, a: 2, b: 9007199254740992 } })
  })
  test('is an empty object when nothing was sent', () => {
    expect(serializer.deserialize(Uint8Array.of(0x0a, 0x00))).toMatchObject({ init: {}, initJson: '{}' })
  })
  test('initJson is never sent', () => {
    expect(roundTrip(new SessionStartFrame({ init: { a: 1 }, initJson: '{"b":2}' }))).toMatchObject({ init: { a: 1 }, initJson: '{"a":1}' })
  })
  test('NaN and the infinities are read, and the text beside them stays as it is', () => {
    expect(start('[NaN, Infinity, -Infinity, "NaN \\" Infinity", {"NaN":NaN}]').init).toEqual([NaN, Infinity, -Infinity, 'NaN " Infinity', { NaN: NaN }])
  })
  test('__proto__ is data and changes no prototype', () => {
    for (const text of ['{"__proto__":{"admin":true}}', '{"__proto__":{"admin":true},"x":NaN}']) {
      const init = start(text).init as Record<string, unknown>
      expect(Object.getPrototypeOf(init)).toBe(Object.prototype)
      expect(init['admin']).toBeUndefined()
      expect(Object.keys(init)[0]).toBe('__proto__')
    }
    const again = roundTrip(new SessionStartFrame({ init: JSON.parse('{"__proto__":{"a":1}}') as unknown })) as SessionStartFrame
    expect(again.initJson).toBe('{"__proto__":{"a":1}}')
  })
  test('half of a surrogate pair inside JSON comes through', () => {
    expect(start('{"a":"\\ud83d"}').init).toEqual({ a: '\ud83d' })
    expect(roundTrip(new RTVIFrame({ data: '\ud83d' }))).toMatchObject({ data: '\ud83d' })
  })
})

test('a byte order mark is text', () => {
  expect(roundTrip(new UserMessageFrame({ text: '\ufeffhi' }))).toMatchObject({ text: '\ufeffhi' })
})

test('plain objects are frames too', () => {
  const frame: Frame = { frame: 'SpeechChunkFrame', speechId: 7n, text: 'hi' }
  expect(serializer.serialize(frame)).toEqual(serializer.serialize(new SpeechChunkFrame({ speechId: 7n, text: 'hi' })))
})

test('RTVI data that is not finite is written as Python writes it', () => {
  const bytes = serializer.serialize(new RTVIFrame({ data: [NaN, Infinity, { a: -Infinity }] }))
  expect(Buffer.from(bytes).toString()).toContain('[NaN,Infinity,{"a":-Infinity}]')
  expect(serializer.deserialize(bytes)).toMatchObject({ data: [NaN, Infinity, { a: -Infinity }] })
})

describe('what the wire cannot carry throws', () => {
  const circular: Record<string, unknown> = {}
  circular['self'] = circular
  test.each<[string, object]>([
    ['a fraction of a millisecond', new UserIdleFrame({ idleMs: 1.5 })],
    ['a number below zero', new UserIdleFrame({ level: -1 })],
    ['a number of more than 32 bits', new UserIdleFrame({ level: 2 ** 32 })],
    ['NaN', new TurnStepFrame({ startMs: NaN })],
    ['a text for a number', { ...new UserIdleFrame(), level: '1' }],
    ['a fraction as the first output', new TurnStepFrame({ firstOutputMs: 0.5 })],
    ['a number for an id', { ...new SpeechEndFrame(), speechId: 5 }],
    ['an id below zero', new SpeechEndFrame({ speechId: -1n })],
    ['an id of more than 64 bits', new SpeechEndFrame({ speechId: 2n ** 64n })],
    ['a number for a count', { ...new TurnStepFrame(), counts: { a: 1 } }],
    ['a count below zero', new TurnStepFrame({ counts: { a: -1n } })],
    ['half of a surrogate pair', new SpeechChunkFrame({ text: 'a\ud83d' })],
    ['half of a surrogate pair in a name of counts', new TurnStepFrame({ counts: { '\ud83d': 1n } })],
    ['null for a text', { ...new SpeechChunkFrame(), text: null }],
    ['a field that is not there', { frame: 'SpeechChunkFrame', speechId: 1n }],
    ['a number for a flag', { ...new ErrorFrame(), fatal: 1 }],
    ['an unknown error code', { ...new ErrorFrame(), code: 'toString' }],
    ['an unknown code of an answer', { ...new ResponseFrame(), code: 'nope' }],
    ['an unknown RTVI type', { ...new RTVIFrame(), type: 'bot-ready' }],
    ['an unknown capability', new SessionStartFrame({ capabilities: new Set(['nope' as never]) })],
    ['data that is undefined', { ...new RTVIFrame(), data: undefined }],
    ['a bigint in data', new RTVIFrame({ data: { a: 1n } })],
    ['a function in data', new RTVIFrame({ data: { a: () => 1 } })],
    ['a symbol in data', new RTVIFrame({ data: [Symbol('x')] })],
    ['a Map in data', new RTVIFrame({ data: { a: new Map() } })],
    ['a Set in data', new RTVIFrame({ data: new Set([1]) })],
    ['data that holds itself', new RTVIFrame({ data: circular })],
    ['a config that is null', { ...new ConfigureFrame(), config: null }],
    ['a text as the languages', new ConfigureFrame({ config: { stt: { languages: 'hi' as never } } })],
    ['a fraction as the patience', new ConfigureFrame({ config: { stt: { patience: 1.5 } } })],
    ['a text as the reason that is a number', { ...new CancelFrame(), reason: 5 }],
  ])('%s', (_name, frame) => {
    refused(frame)
  })
  // The protobuf library refuses these too, but it quotes the value and does not know our names.
  const whole32 = 'must be a whole number from 0 to 4294967295'
  const whole64 = 'must be a whole number from 0 to 18446744073709551615, as a bigint'
  test.each<[string, object]>([
    [`idleMs ${whole32}`, new UserIdleFrame({ idleMs: 1.5 })],
    [`idleMs ${whole32}`, new UserIdleFrame({ idleMs: -7 })],
    [`level ${whole32}`, { ...new UserIdleFrame(), level: true }],
    [`startMs ${whole32}`, { ...new TurnStepFrame(), startMs: true }],
    [`durationMs ${whole32}`, { ...new TurnStepFrame(), durationMs: true }],
    [`firstOutputMs ${whole32}`, { ...new TurnStepFrame(), firstOutputMs: true }],
    [`stt.patience ${whole32}`, { ...new ConfigureFrame(), config: { stt: { patience: true } } }],
    [`idle.timeoutMs ${whole32}`, { ...new ConfigureFrame(), config: { idle: { timeoutMs: true } } }],
    [`late.afterMs ${whole32}`, { ...new ConfigureFrame(), config: { late: { afterMs: true } } }],
    [`speechId ${whole64}`, { ...new SpeechEndFrame(), speechId: true }],
    [`turnId ${whole64}`, { ...new TurnStepFrame(), turnId: true }],
    [`counts['rows'] ${whole64}`, { ...new TurnStepFrame(), counts: { rows: true } }],
    ['code is not one the wire has', { ...new ErrorFrame(), code: 'toString' }],
    ['the RTVI type is not one the wire has', { ...new RTVIFrame(), type: 'constructor' }],
    ['a capability is not one the wire has', new SessionStartFrame({ capabilities: new Set(['valueOf' as never]) })],
  ])('and the log says: %s', (why, frame) => {
    expect(refused(frame).message).toBe(`${(frame as Frame).frame} cannot be sent: ${why}`)
  })
  test('and the message does not repeat what was said', () => {
    expect(refused(new SpeechChunkFrame({ text: 'my secret\ud83d' })).message).not.toContain('secret')
  })
})

describe('at most 2,000 levels', () => {
  const nested = (levels: number, inside: unknown): unknown => {
    let value = inside
    for (let i = 0; i < levels; i++) value = i % 2 ? [value] : { a: value }
    return value
  }
  const why = 'nested too deeply: at most 2,000 levels are allowed'

  test.each([['plain', 1], ['with NaN', NaN], ['with a toJSON', new Date(0)]])('go out and come in, and one more is refused: %s', (_name, inside) => {
    const [fine, deep] = [nested(2_000, inside), nested(2_001, inside)]
    const data = JSON.parse(JSON.stringify({ inside }), (_key, item: unknown) => (Number.isNaN(inside) && item === null ? NaN : item)).inside as unknown
    const { data: message, ...rest } = roundTrip(new RTVIFrame({ data: fine })) as RTVIFrame
    expect(flat(message)).toEqual(flat(nested(2_000, data)))
    expect({ ...rest, data: null }).toEqual({ ...new RTVIFrame({ data: null }) })
    expect(flat((roundTrip(new SessionStartFrame({ init: fine })) as SessionStartFrame).init)).toEqual(flat(nested(2_000, data)))
    expect(refused(new RTVIFrame({ data: deep })).message).toBe(`RTVIFrame cannot be sent: data is ${why}`)
    expect(refused(new SessionStartFrame({ init: deep })).message).toBe(`SessionStartFrame cannot be sent: init is ${why}`)
  })
  test.each(['1', 'NaN', '-Infinity'])('one more is refused on the way in, around %s', (inside) => {
    const text = (levels: number): string => '{"a":'.repeat(levels) + inside + '}'.repeat(levels)
    expect(() => start(text(2_001))).toThrow(new MalformedFrameError(`Decoder for 'session_start' failed: init is ${why}`))
    expect(() => start(text(400_000))).toThrow(new MalformedFrameError(`Decoder for 'session_start' failed: init is ${why}`))
    expect(() => start(text(2_000))).not.toThrow()
  })
})

describe('a bad payload', () => {
  test.each(['{"name": secret}', '{"name": "secret', '[NaN secret]'])('%s is refused without quoting it', (text) => {
    try {
      start(text)
      expect.fail('it was read')
    } catch (error) {
      expect(error).toBeInstanceOf(MalformedFrameError)
      expect((error as Error).message).toBe("Decoder for 'session_start' failed: init is not valid JSON")
      expect((error as Error).cause).toBeUndefined()
    }
  })
})

test.each<[string, Config]>([
  ['a language on one leg', { tts: { language: 'hi' } }],
  ['an empty voice', { tts: { voice: ' ' } }],
  ['an empty model', { stt: { model: '' } }],
  ['a patience that is out of range', { stt: { patience: 11 } }],
])('a config off the wire with %s is a MalformedFrameError, as in Python', (_name, config) => {
  const bytes = serializer.serialize(new ConfigureFrame({ config }))
  expect(() => serializer.deserialize(bytes)).toThrow(MalformedFrameError)
  expect(() => serializer.deserializeMessage(bytes)).toThrow(/^Decoder for 'request' failed: /)
})
