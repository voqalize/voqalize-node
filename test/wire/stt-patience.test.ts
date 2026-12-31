/** Port of `wire/test_stt_patience.py`, as tests of `checkConfig`. */
import { expect, test } from 'vitest'
import { ConfigError } from '../../src/index.ts'
import { checkConfig } from '../../src/internal/config-rules.ts'
import { WireSerializer } from '../../src/wire/index.ts'
import { ConfigureFrame, PATIENCE_MAX, PATIENCE_MIN } from '../../src/wire/index.ts'

test('both ends of the scale are allowed', () => {
  checkConfig({ stt: { patience: PATIENCE_MIN } })
  checkConfig({ stt: { patience: PATIENCE_MAX } })
  expect([PATIENCE_MIN, PATIENCE_MAX]).toEqual([0, 10])
})

test('left out is not zero', () => {
  const serializer = new WireSerializer()
  const received = (stt: { patience?: number }) => {
    const frame = serializer.deserialize(serializer.serialize(new ConfigureFrame({ config: { stt } })))
    return (frame as ConfigureFrame).config.stt?.patience
  }
  expect(received({})).toBeNull()
  expect(received({ patience: 0 })).toBe(0)
})

test.each([-1, PATIENCE_MAX + 1, 100, 500, NaN, Infinity])('%d is off the scale', (patience) => {
  expect(() => checkConfig({ stt: { patience } })).toThrow(ConfigError)
  expect(() => checkConfig({ stt: { patience } })).toThrow(/^stt\.patience is/)
})

test('the message says that it is a scale and not a time', () => {
  expect(() => checkConfig({ stt: { patience: 500 } })).toThrow(/scale, not a duration/)
})

test.each([5.5, 0.1, 9.999])('%d is no whole number, and refused before anything is sent', (patience) => {
  expect(() => checkConfig({ stt: { patience } })).toThrow(new ConfigError(`stt.patience is ${patience}, and it must be a whole number from 0 to 10.`))
})

test('patience is no language, so it needs no other side', () => {
  checkConfig({ stt: { patience: 9 } })
})

test('patience goes together with two languages', () => {
  checkConfig({ stt: { languages: ['ta'], patience: 9 }, tts: { language: 'ta' } })
})
