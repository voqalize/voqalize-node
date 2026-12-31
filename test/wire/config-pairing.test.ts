/**
 * Port of `wire/test_config_pairing.py`. Python checks a config where it is made; Node's is a plain
 * object, so these are tests of `checkConfig`, which `session.configure()` calls first.
 */
import { expect, test } from 'vitest'
import { ConfigError } from '../../src/index.ts'
import { checkConfig, copyConfig } from '../../src/internal/config-rules.ts'
import type { Config } from '../../src/wire/config.ts'

test('a language on one side only is refused', () => {
  expect(() => checkConfig({ tts: { language: 'hi' } })).toThrow(ConfigError)
  expect(() => checkConfig({ tts: { language: 'hi' } })).toThrow(/tts\.language but not stt\.language/)
  expect(() => checkConfig({ stt: { languages: ['hi'] } })).toThrow(/stt\.language but not tts\.language/)
})

test('the two sides may differ as long as both are named', () => {
  checkConfig({ stt: { languages: ['as'] }, tts: { language: 'hi' } })
})

test('changing only the voice touches no language', () => {
  checkConfig({ tts: { voice: 'aurivox-1/gaurav' } })
})

test('a config without any language is fine', () => {
  checkConfig({ idle: { timeoutMs: 0 } })
  checkConfig({})
})

// ─── Beyond Python's tests ────────────────────────────────────────────────────

test('null, undefined and an empty list name nothing', () => {
  checkConfig({ tts: null, stt: undefined, idle: null })
  checkConfig({ tts: { voice: null, language: undefined }, stt: { languages: [], model: null, patience: null } })
  checkConfig({ tts: { language: 'hi' }, stt: { languages: ['hi'] } })
  expect(() => checkConfig({ tts: { language: 'hi' }, stt: { languages: [] } })).toThrow(ConfigError)
})

test('the first thing wrong is the one that is said, in Python\'s order', () => {
  const wrong = { tts: { voice: '', language: '' }, stt: { languages: ['hi', ' '], model: '', patience: 11 } }
  const message = (config: Config) => {
    try {
      checkConfig(config)
    } catch (error) {
      return (error as Error).message.split('. ')[0]
    }
    return 'fine'
  }
  expect(message(wrong)).toBe('tts.voice is an empty string')
  expect(message({ ...wrong, tts: { language: '\u0085' } })).toBe('tts.language is an empty string')
  expect(message({ stt: wrong.stt })).toBe('stt.languages is an empty string')
  expect(message({ stt: { ...wrong.stt, languages: ['hi'] } })).toBe('stt.model is an empty string')
  expect(message({ stt: { languages: ['hi'], patience: 11 } })).toBe('stt.patience is 11, outside the range 0 to 10')
  expect(message({ stt: { languages: ['hi'] } })).toBe('This configuration sets stt.language but not tts.language')
})

test.each([
  ['a misspelled setting', { tts: { voise: 'x' } }],
  ['a setting that Python calls deprecated', { stt: { language: 'hi' } }],
  ['an unknown section', { stt2: {} }],
  ['a section that is no object', { tts: 'aurivox-1/ananya' }],
  ['a list', []],
  ['a number for a section', { idle: 5 }],
  ['a voice that is no string', { tts: { voice: 5 } }],
  ['a language that is no string', { tts: { language: 'hi' }, stt: { languages: [null] } }],
  ['languages that are no list', { tts: { language: 'hi' }, stt: { languages: new Set(['hi']) } }],
  ['patience as text', { stt: { patience: '5' } }],
  ['nothing', undefined],
])('a caller without types learns of %s', (_, config) => {
  expect(() => checkConfig(config as Config)).toThrow(TypeError)
})

test('a copy has every setting, and leaves out what was left out', () => {
  const config = {
    tts: { voice: 'v', language: 'hi' }, stt: { languages: ['hi'], model: 'm', patience: 3 }, idle: { timeoutMs: 1 },
    ack: { enabled: true }, redial: { enabled: false }, late: { enabled: true, afterMs: 6000, text: '' },
  }
  expect(copyConfig(config)).toEqual(config)
  expect(copyConfig({ tts: null, late: {} })).toEqual({ tts: null, late: {} })
})
