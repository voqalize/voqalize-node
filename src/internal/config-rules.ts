/**
 * What `session.configure()` refuses before it sends anything: the rules that Python keeps in the
 * constructors of its config classes, in their order and with their words.
 */
import { ConfigError } from '../errors.ts'
import { PATIENCE_MAX, PATIENCE_MIN, type Config } from '../wire/config.ts'
import { pyRepr } from './py-repr.ts'
import { pyStrip } from './py-space.ts'

/** Every section and its settings. A name that is not here is a typing error, or not offered. */
const SETTINGS: { readonly [Section in keyof Config]-?: readonly (keyof NonNullable<Config[Section]>)[] } = {
  tts: ['voice', 'language'],
  stt: ['languages', 'model', 'patience'],
  idle: ['timeoutMs'],
  ack: ['enabled'],
  redial: ['enabled'],
  late: ['enabled', 'afterMs', 'text'],
}

/** For callers without a type checker: Python's constructors refuse an unknown name too. */
function checkNames(where: string, value: object, known: readonly string[]): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError(`${where} must be an object`)
  for (const [name, setting] of Object.entries(value)) {
    if (setting !== undefined && !known.includes(name)) throw new TypeError(`${where} has no setting ${pyRepr(name)}`)
  }
}

function checkNamed(where: string, value: string | null | undefined): void {
  if (value == null) return
  if (typeof value !== 'string') throw new TypeError(`${where} must be a string`)
  if (pyStrip(value) === '') {
    throw new ConfigError(
      `${where} is an empty string. Leave it as None to keep the current setting, or name one.`,
    )
  }
}

function checkLanguages(languages: readonly string[]): void {
  if (typeof languages === 'string') {
    const text = pyRepr(languages)
    throw new ConfigError(
      `stt.languages is the string ${text}; it takes a list of languages, such as (${text},).`,
    )
  }
  if (!Array.isArray(languages)) throw new TypeError('stt.languages must be a list')
  for (const each of languages) {
    if (typeof each !== 'string') throw new TypeError('stt.languages must be a list of strings')
    checkNamed('stt.languages', each)
  }
}

/**
 * Throws a `ConfigError` for settings that cannot be right, and a `TypeError` for ones that the
 * types already forbid. Whether Voqalize has a voice or a language is for Voqalize to say.
 */
export function checkConfig(config: Config): void {
  checkNames('the config', config, Object.keys(SETTINGS))
  for (const section of Object.keys(SETTINGS) as (keyof Config)[]) {
    if (config[section] != null) checkNames(section, config[section], SETTINGS[section])
  }
  const { tts, stt } = config
  checkNamed('tts.voice', tts?.voice)
  checkNamed('tts.language', tts?.language)
  if (stt?.languages != null) checkLanguages(stt.languages)
  checkNamed('stt.model', stt?.model)
  const patience = stt?.patience
  if (patience != null) {
    if (typeof patience !== 'number') throw new TypeError('stt.patience must be a number')
    // Written this way round so that NaN is refused.
    if (!(patience >= PATIENCE_MIN && patience <= PATIENCE_MAX)) {
      throw new ConfigError(
        `stt.patience is ${patience}, outside the range ${PATIENCE_MIN} to ${PATIENCE_MAX}. ` +
          `It is a scale, not a duration in milliseconds or frames: ${PATIENCE_MIN} answers as soon as it can and ` +
          `${PATIENCE_MAX} waits longest. Unset takes the deployment's calibration, which is 3.`,
      )
    }
    // The wire has no fractions. Python finds out only when it sends, and `configure` then waits for nothing.
    if (!Number.isInteger(patience)) {
      throw new ConfigError(`stt.patience is ${patience}, and it must be a whole number from ${PATIENCE_MIN} to ${PATIENCE_MAX}.`)
    }
  }
  // Checked here because rounding would make true into 1.
  for (const [where, ms] of [['idle.timeoutMs', config.idle?.timeoutMs], ['late.afterMs', config.late?.afterMs]] as const) {
    if (ms != null && typeof ms !== 'number') throw new TypeError(`${where} must be a number`)
  }
  const spoken = tts?.language != null
  const heard = (stt?.languages?.length ?? 0) > 0
  if (spoken !== heard) {
    const [named, missing] = spoken ? ['tts', 'stt'] : ['stt', 'tts']
    throw new ConfigError(
      `This configuration sets ${named}.language but not ${missing}.language. ` +
        'A language has two legs — the recognizer and the recorded speaker — and moving one without the other ' +
        'is silent: the words stay right and only the voice is wrong. Set both, even when they differ.',
    )
  }
}

/** Whether it names a voice or a language, which only a Voqalize with `string_config` reads. */
export function namesAString({ tts, stt }: Config): boolean {
  return (stt?.languages?.length ?? 0) > 0 || tts?.voice != null || tts?.language != null
}

const wholeMs = (ms: number | null | undefined): number | null | undefined => (ms == null ? ms : Math.round(ms))

/**
 * A copy that later changes to the caller's object do not reach: a frame is written after `configure`
 * returned. Times become whole numbers, because the wire has no others.
 */
export function copyConfig({ tts, stt, idle, ack, redial, late }: Config): Config {
  return {
    tts: tts && { ...tts },
    stt: stt && { ...stt, languages: stt.languages && [...stt.languages] },
    idle: idle && { ...idle, timeoutMs: wholeMs(idle.timeoutMs) },
    ack: ack && { ...ack },
    redial: redial && { ...redial },
    late: late && { ...late, afterMs: wholeMs(late.afterMs) },
  }
}
