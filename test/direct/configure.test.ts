/**
 * Port of `direct/test_configure.py`: one request out, exactly one answer back, from the places where
 * a brain really changes its settings: inside a turn, and before the greeting. Over the runner and
 * the adapter, without a socket.
 *
 * Python's catalogue members are strings here, so two of its tests differ in what they name:
 * `TuningBrain` needs the capability for strings from its `tts.language` on, as Python's does.
 */
import { describe, expect, test } from 'vitest'
import type { TurnObs } from '../../src/conformance/driver.ts'
import { Brain, RequestRejected, SpeechChunk, SpeechEnd, SpeechStart, TimeoutError, Unsupported, type Session, type UserMessage } from '../../src/index.ts'
import { REQUEST_TIMEOUT_MS } from '../../src/session.ts'
import type { Config } from '../../src/wire/config.ts'
import { ResponseFrame, type Frame } from '../../src/wire/frames.ts'
import { Capability, ErrorCode } from '../../src/wire/vocabulary.ts'
import { ofKind } from '../support/adapter.ts'
import { FakeVoqalize } from '../support/voqalize.ts'

/** Answers every request, as Voqalize does: accepted, unless a test says otherwise. */
class Voqalize extends FakeVoqalize {
  reject: string | null = null
  rejectCode: ErrorCode | null = null
  withhold = false

  override other(frame: Frame): void {
    if (frame.frame !== 'ConfigureFrame' || this.withhold) return
    this.call.runner.enqueueInbound(new ResponseFrame({
      requestId: frame.requestId, accepted: this.reject === null, detail: this.reject ?? '', code: this.rejectCode,
    }))
  }

  get requests() {
    return ofKind(this.log, 'ConfigureFrame')
  }

  get configs(): Config[] {
    return this.requests.map((frame) => frame.config)
  }
}

const spoken = (turn: TurnObs): string => turn.units.flatMap((unit) => unit.texts).join('')

async function* say(text: string) {
  yield new SpeechStart()
  yield new SpeechChunk(text)
  yield new SpeechEnd()
}

const TAMIL: Config = { stt: { languages: ['ta'] }, tts: { language: 'ta' } }

/** Changes its settings inside the turn, and says what came back. */
class TuningBrain extends Brain {
  config = TAMIL

  override async greet(_session: Session): Promise<string> {
    return 'hello'
  }

  override async *onUserMessage(session: Session, _msg: UserMessage) {
    yield* say(await this.outcomeOf(session))
  }

  async outcomeOf(session: Session): Promise<string> {
    try {
      await session.configure(this.config)
      return 'accepted'
    } catch (error) {
      if (error instanceof RequestRejected) return `rejected ${error.op} ${error.code}: ${error.detail}`
      if (error instanceof Unsupported) return `unsupported ${error.capability}`
      if (error instanceof TimeoutError) return `unanswered: ${error.message}`
      throw error
    }
  }
}

const FIRST: Config = { tts: { voice: 'aurivox-1/gaurav' }, idle: { timeoutMs: 0 } }

/** Once before the greeting, and once more inside the turn. */
class TwiceBrain extends TuningBrain {
  override async onSessionStart(session: Session) {
    await session.configure(FIRST)
  }
}

const firstIndex = (voqalize: Voqalize, kind: Frame['frame']): number => voqalize.log.findIndex(({ frame }) => frame === kind)

async function started(brain: Brain, without: Capability | null = null): Promise<Voqalize> {
  const voqalize = new Voqalize(brain)
  if (without !== null) voqalize.capabilities.delete(without)
  await voqalize.startSession()
  return voqalize
}

test('an accepted request returns, and the turn completes', async () => {
  const voqalize = await started(new TuningBrain())
  expect(spoken(await voqalize.userSays('switch to tamil'))).toBe('accepted')
  expect(voqalize.configs).toEqual([TAMIL])
})

test('a refusal is thrown with the words of Voqalize', async () => {
  const voqalize = await started(new TuningBrain())
  voqalize.reject = "no recognizer for language 'ta'"
  expect(spoken(await voqalize.userSays('switch to tamil'))).toBe("rejected configure null: no recognizer for language 'ta'")
})

test('a request without an answer times out, and the session lives', async () => {
  const voqalize = await started(new TuningBrain())
  voqalize.withhold = true
  const unanswered = spoken(await voqalize.userSays('switch to tamil', REQUEST_TIMEOUT_MS))
  expect(unanswered).toMatch(/^unanswered: configure: Voqalize did not answer/)
  expect(unanswered).toContain('unknown')
  voqalize.withhold = false
  expect(spoken(await voqalize.userSays('switch to tamil'))).toBe('accepted')
})

test('every request has its own id', async () => {
  const voqalize = await started(new TwiceBrain())
  await voqalize.userSays('switch to tamil')
  expect(voqalize.requests.map((frame) => frame.requestId)).toEqual([1n, 2n])
})

test('a request of onSessionStart goes out before the greeting', async () => {
  const voqalize = await started(new TwiceBrain())
  expect(firstIndex(voqalize, 'ConfigureFrame')).toBeGreaterThanOrEqual(0)
  expect(firstIndex(voqalize, 'SpeechChunkFrame')).toBeGreaterThan(firstIndex(voqalize, 'ConfigureFrame'))
})

test('a refusal at the start of the session fails the session', async () => {
  const voqalize = new Voqalize(new TwiceBrain())
  voqalize.reject = "no voice 'omnivoice/gaurav'"
  await voqalize.startSession()
  expect(firstIndex(voqalize, 'SpeechChunkFrame')).toBe(-1)
  expect(ofKind(voqalize.log, 'ErrorFrame').map((frame) => [frame.fatal, frame.message])).toEqual([
    [true, "on_session_start failed: configure rejected: no voice 'omnivoice/gaurav'"],
  ])
})

test('the sections travel as one request', async () => {
  const voqalize = await started(new TwiceBrain())
  await voqalize.userSays('switch to tamil')
  expect(voqalize.configs).toEqual([FIRST, TAMIL])
})

describe('strings', () => {
  const STRINGS: Config = { stt: { languages: ['ta'] }, tts: { voice: 'omnivoice/gauri', language: 'ta' } }
  const brain = () => Object.assign(new TuningBrain(), { config: STRINGS })

  test('reach a Voqalize that reads them', async () => {
    const voqalize = await started(brain())
    expect(spoken(await voqalize.userSays('switch to tamil'))).toBe('accepted')
    expect(voqalize.configs).toEqual([STRINGS])
  })

  test.each([brain, () => new TuningBrain()])('are refused here when Voqalize does not read them', async (make) => {
    const voqalize = await started(make(), Capability.STRING_CONFIG)
    expect(spoken(await voqalize.userSays('switch to tamil'))).toBe('unsupported string_config')
    expect(voqalize.requests).toEqual([])
  })

  test('that are refused name their code, and none reads as null', async () => {
    const voqalize = await started(brain())
    voqalize.reject = "no voice 'omnivoice/gauri'"
    voqalize.rejectCode = ErrorCode.UNSUPPORTED_VOICE
    expect(spoken(await voqalize.userSays('switch to tamil')))
      .toBe("rejected configure unsupported_voice: no voice 'omnivoice/gauri'")
    voqalize.rejectCode = null
    voqalize.reject = 'refused'
    expect(spoken(await voqalize.userSays('switch to tamil'))).toBe('rejected configure null: refused')
  })
})

/** Asks before the greeting, and says in the turn whether it could. */
class StartBrain extends TuningBrain {
  readonly #can: 'canRedial' | 'canLate'
  #outcome = ''

  constructor(config: Config, can: 'canRedial' | 'canLate') {
    super()
    this.config = config
    this.#can = can
  }

  override async onSessionStart(session: Session) {
    this.#outcome = `${await this.outcomeOf(session)} ${this.#can}=${session[this.#can]}`
  }

  override async *onUserMessage(_session: Session, _msg: UserMessage) {
    yield* say(this.#outcome)
  }
}

describe('what an older Voqalize would skip without a word', () => {
  const LATE: Config = { late: { afterMs: 30000, text: 'Give me a moment to think about that.' } }
  test.each<[string, Config, 'canRedial' | 'canLate', Capability | null, string, number]>([
    ['redial, honoured', { redial: { enabled: true } }, 'canRedial', null, 'accepted canRedial=true', 1],
    ['redial, not honoured', { redial: { enabled: true } }, 'canRedial', Capability.REDIAL, 'unsupported redial canRedial=false', 0],
    ['redial off, which needs nothing', { redial: { enabled: false } }, 'canRedial', Capability.REDIAL, 'accepted canRedial=false', 1],
    ['the late line, honoured', LATE, 'canLate', null, 'accepted canLate=true', 1],
    ['the late line off, not honoured', { late: { enabled: false } }, 'canLate', Capability.LATE, 'unsupported late canLate=false', 0],
  ])('%s', async (_, config, can, without, outcome, sent) => {
    const voqalize = await started(new StartBrain(config, can), without)
    expect(spoken(await voqalize.userSays('hello'))).toBe(outcome)
    expect(voqalize.configs).toEqual(sent === 1 ? [config] : [])
  })
})
