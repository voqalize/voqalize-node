import { randomBytes } from 'node:crypto'
import type { Clock } from '../internal/clock.ts'
import { handled } from '../internal/promises.ts'
import { systemClock } from '../internal/system-clock.ts'
import * as checks from './checks.ts'
import { DirectConnection, generateKeypair, mintTokenAt } from './connection.ts'
import { VoqalizeDriver } from './driver.ts'
import {
  BARGE_SENTINEL,
  CANCEL_CORRECTION,
  CANCEL_OPENING,
  CANCEL_PREFIX,
  COUNT_SLOWLY,
  DO_PREFIX,
  GREETING_TEXT,
  IDLE_NUDGE,
  RAISE,
  SAY_PREFIX,
  SILENT_PREFIX,
  SPEAK_RAISE_PREFIX,
  STORY_PREFIX,
  storyOpening,
  TWO,
  TWO_FIRST,
  TWO_SECOND,
  type RecordedMessage,
} from './reference.ts'

/** The options of `ScenarioContext`. */
export interface ScenarioContextOptions {
  /** The key to sign tokens with, as PEM text. Null sends none, for a brain with `allowUnverified`. */
  readonly privateKeyPem: string | null
  /** The agent to call as, `'agent_conformance'` by default. */
  readonly agentId?: string | undefined
  /** How long to wait for the brain each time, 5000 by default. */
  readonly defaultTimeoutMs?: number | undefined
}

/** For the tests: another clock, and another way to reach the brain. @internal */
export interface ScenarioInternals {
  readonly clock: Clock
  readonly dial?: ((brainUrl: string, sessionId: string, token: string | null) => DirectConnection) | undefined
}

/** Opens calls to the brain that a scenario tests. */
export class ScenarioContext {
  readonly brainUrl: string
  readonly privateKeyPem: string | null
  readonly agentId: string
  readonly defaultTimeoutMs: number
  #internals: ScenarioInternals = { clock: systemClock }
  #drivers: VoqalizeDriver[] = []

  constructor(brainUrl: string, options: ScenarioContextOptions) {
    this.brainUrl = brainUrl
    this.privateKeyPem = options.privateKeyPem
    this.agentId = options.agentId ?? 'agent_conformance'
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 5_000
  }

  /** The same with a clock. @internal */
  static withInternals(brainUrl: string, options: ScenarioContextOptions, internals: ScenarioInternals): ScenarioContext {
    const context = new ScenarioContext(brainUrl, options)
    context.#internals = internals
    return context
  }

  /** A new id for a call. */
  newSessionId(): string {
    return `conf-${randomBytes(6).toString('hex')}`
  }

  /** Connects to the brain, and gives the driver of the call. */
  connect(
    options: {
      /**
       * `'valid'`, the default, signs a token. `'none'` sends none. Anything else is sent as the
       * token itself.
       */
      readonly auth?: string | undefined
      /** A new id by default. */
      readonly sessionId?: string | undefined
      /** Another key to sign with, as PEM text. */
      readonly signWith?: string | undefined
    } = {},
  ): Promise<VoqalizeDriver> {
    return handled(this.#connect(options))
  }

  /** Closes every call that it opened. Rejects as `VoqalizeDriver.close` does, when all are closed. */
  close(): Promise<void> {
    return handled(this.#close())
  }

  /** The same as `close`, for `await using`. */
  [Symbol.asyncDispose](): Promise<void> {
    return this.close()
  }

  async #connect({ auth = 'valid', sessionId: given, signWith }: NonNullable<Parameters<ScenarioContext['connect']>[0]>) {
    const { clock, dial } = this.#internals
    const { agentId, defaultTimeoutMs } = this
    const sessionId = given || this.newSessionId()
    const privateKeyPem = signWith || this.privateKeyPem
    const signed = (): string | null =>
      privateKeyPem ? mintTokenAt({ privateKeyPem, sessionId, agentId, ttlMs: 60_000 }, clock) : null
    const token = auth === 'valid' ? signed() : auth === 'none' ? null : auth
    const connection = dial?.(this.brainUrl, sessionId, token) ?? DirectConnection.withClock(clock, this.brainUrl, sessionId, { token })
    const driver = VoqalizeDriver.withClock(clock, connection, { sessionId, defaultTimeoutMs })
    await driver.open()
    this.#drivers.push(driver)
    return driver
  }

  async #close(): Promise<void> {
    const drivers = this.#drivers
    this.#drivers = []
    const failures: unknown[] = []
    for (const driver of drivers) await driver.close().catch((error: unknown) => failures.push(error))
    if (failures.length > 0) throw failures[0]
  }
}

/** One thing that a brain must do, and the test of it. */
export interface Scenario {
  readonly name: string
  readonly description: string
  /** Rejects when the brain does not do it. */
  readonly run: (context: ScenarioContext) => Promise<void>
  /** Whether only a brain that knows the reference brain's words can pass it. */
  readonly requiresReference: boolean
  /** Its groups, such as `'auth'`. */
  readonly tags: readonly string[]
}

/** A call that has begun: the greeting is over, if there was one. */
async function begin(context: ScenarioContext): Promise<VoqalizeDriver> {
  const driver = await context.connect()
  await driver.startSession()
  return driver
}

const user = (content: string): RecordedMessage => ({ role: 'user', content })
const assistant = (content: string): RecordedMessage => ({ role: 'assistant', content })

/**
 * How much longer to listen for words after an interruption. The brain says them 500 ms after the words
 * before. Python's kit looks after 400 ms, so it passes a brain that never stops.
 */
const TAIL_MS = 500

/** The scenarios, in the order they run. */
export const CATALOG: readonly Scenario[] = [
  {
    name: 'greeting',
    description: 'Brain greets on session start (turn 1).',
    run: async (context) => {
      const driver = await context.connect()
      checks.checkGreeting(await driver.startSession())
    },
    requiresReference: false,
    tags: [],
  },
  {
    name: 'single_turn',
    description: 'One user turn: spoken, completed, one closed bracket.',
    run: async (context) => {
      const driver = await begin(context)
      const turn = await driver.userSays('hello there')
      checks.checkSpoke(turn)
      checks.checkCompleted(turn)
      checks.checkBracketsClosed(turn)
      checks.checkSpeechIdsMonotonic(turn)
      checks.checkBoundToTurn(driver, turn)
    },
    requiresReference: false,
    tags: [],
  },
  {
    name: 'multi_turn',
    description: 'Two turns with monotone turn ids, no proactive speech.',
    run: async (context) => {
      const driver = await begin(context)
      const first = await driver.userSays('first question')
      const second = await driver.userSays('second question')
      for (const turn of [first, second]) {
        checks.checkCompleted(turn)
        checks.checkBracketsClosed(turn)
      }
      checks.require(
        second.turnId > first.turnId,
        `second turn ${second.turnId} not greater than first ${first.turnId} — turn ids must be session-monotonic`,
      )
      checks.checkNoUnsolicitedTurns(driver, [first.turnId, second.turnId])
    },
    requiresReference: false,
    tags: [],
  },
  {
    name: 'two_units_one_turn',
    description: 'One turn, two speech units with monotone speech ids.',
    run: async (context) => {
      const driver = await begin(context)
      const turn = await driver.userSays(TWO)
      checks.checkCompleted(turn)
      checks.checkBracketsClosed(turn)
      checks.checkSpeechIdsMonotonic(turn)
      checks.require(turn.units.length === 2, `expected 2 units for a two-unit turn, saw ${turn.units.length}`)
      const texts = turn.units.map((unit) => unit.text)
      const expected = [TWO_FIRST, TWO_SECOND]
      checks.require(checks.same(texts, expected), `two-unit texts ${checks.show(texts)} != ${checks.show(expected)}`)
    },
    requiresReference: true,
    tags: [],
  },
  {
    name: 'barge_in',
    description: 'Barge-in watermark: cut the tail, answer nothing back.',
    run: async (context) => {
      const driver = await begin(context)
      const turn = await driver.bargeIn(COUNT_SLOWLY)
      await driver.until(() => checks.said(driver, turn.turnId, BARGE_SENTINEL) !== undefined, TAIL_MS)
      checks.checkWatermarkNotEchoed(driver)
      checks.checkNoSpeechAfterBargeIn(driver, turn, BARGE_SENTINEL)
    },
    requiresReference: true,
    tags: [],
  },
  {
    name: 'brain_error_isolated',
    description: 'A raising brain costs one turn; the next turn answers normally.',
    run: async (context) => {
      const driver = await begin(context)
      const faulted = await driver.userSays(RAISE, { timeoutMs: 3_000 })
      checks.checkBracketsClosed(faulted)
      const recovered = await driver.userSays('are you still there')
      checks.checkSpoke(recovered)
      checks.checkCompleted(recovered)
      checks.checkBracketsClosed(recovered)
      checks.checkNoUnsolicitedTurns(driver, [faulted.turnId, recovered.turnId])
    },
    requiresReference: true,
    tags: ['fault'],
  },
  {
    name: 'brain_error_after_speech_keeps_heard',
    description: 'Speak-then-raise: the bracket closes and heard text is committed.',
    run: async (context) => {
      const driver = await begin(context)
      const text = `${SPEAK_RAISE_PREFIX}acknowledged`
      const turn = await driver.userSays(text, { timeoutMs: 3_000 })
      checks.checkCompleted(turn)
      checks.checkSpoke(turn)
      checks.checkBracketsClosed(turn)
      checks.checkConversationHeard(await driver.dumpConversation(), [user(text), assistant('acknowledged')])
    },
    requiresReference: true,
    tags: ['fault'],
  },
  {
    name: 'reject_bad_token',
    description: 'Wrong-key token is rejected with close code 4000.',
    run: async (context) => {
      const driver = await context.connect({ signWith: generateKeypair().privatePem })
      const code = await driver.waitClosed({ timeoutMs: 3_000 })
      checks.require(
        code === 4000,
        `brain accepted a wrong-key token (close code ${code}, expected 4000) — auth MUST reject a token it can't verify`,
      )
    },
    requiresReference: false,
    tags: ['auth'],
  },
  {
    name: 'heard_truth_conversation',
    description: 'Committed conversation is HEARD text, in order.',
    run: async (context) => {
      const driver = await begin(context)
      const text = `${SAY_PREFIX}banana`
      await driver.userSays(text)
      checks.checkConversationHeard(await driver.dumpConversation(), [assistant(GREETING_TEXT), user(text), assistant('banana')])
    },
    requiresReference: true,
    tags: [],
  },
  {
    name: 'heard_truth_barge_in',
    description: 'Barged-in assistant message is the partial heard text, not the tail.',
    run: async (context) => {
      const driver = await begin(context)
      const turn = await driver.bargeIn(COUNT_SLOWLY)
      checks.checkWatermarkNotEchoed(driver)
      const messages = checks.listIn(await driver.dumpConversation(), 'messages')
      const last = messages.findLast((message) => checks.field(message, 'role') === 'assistant')
      const content = last === undefined ? null : checks.field(last, 'content')
      checks.require(
        typeof content === 'string' && !content.includes(BARGE_SENTINEL),
        `barged-in assistant message committed the un-heard tail: ${checks.show(last === undefined ? [] : [last])}`,
      )
      // Read now, as in Python: words that came after the interruption count as well.
      const heard = turn.units.at(-1)?.text ?? ''
      checks.require(content === heard, `committed heard ${checks.show(content)} != driver-finalized heard-truth ${checks.show(heard)}`)
    },
    requiresReference: true,
    tags: [],
  },
  {
    name: 'heard_truth_multi_interruption',
    description: 'Story → interrupt → interrupt → finish: history interleaves partial heard turns in order (the classic implementation trap).',
    run: async (context) => {
      const driver = await begin(context)
      const a = await driver.bargeIn(`${STORY_PREFIX}beanstalk`)
      const b = await driver.bargeIn(`${STORY_PREFIX}jack and jill`)
      const c = await driver.userSays(`${STORY_PREFIX}giant killer`)
      checks.checkWatermarkNotEchoed(driver)
      const cut = [['first', a, storyOpening('beanstalk')], ['second', b, storyOpening('jack and jill')]] as const
      for (const [which, { heard }, expected] of cut) {
        checks.require(heard === expected, `${which} cut turn heard-truth ${checks.show(heard)} != ${checks.show(expected)}`)
      }
      // The last one was heard to its end.
      checks.require(c.text.includes(BARGE_SENTINEL), `final un-interrupted turn dropped its tail: ${checks.show(c.text)}`)
      const state = await driver.dumpConversation()
      checks.checkConversationSequence(state, [
        assistant(GREETING_TEXT),
        user(`${STORY_PREFIX}beanstalk`),
        assistant(cut[0][2]),
        user(`${STORY_PREFIX}jack and jill`),
        assistant(cut[1][2]),
        user(`${STORY_PREFIX}giant killer`),
        assistant(c.text),
      ])
    },
    requiresReference: true,
    tags: ['interruption'],
  },
  {
    name: 'heard_truth_barge_in_before_audio',
    description: 'Barge-in before any audio: no assistant message committed, user turn kept.',
    run: async (context) => {
      const driver = await begin(context)
      const text = `${SILENT_PREFIX}nothing`
      const { heard } = await driver.bargeIn(text, { waitForSpeech: false, speakDelayMs: 150 })
      checks.checkWatermarkNotEchoed(driver)
      checks.require(!heard, `expected empty heard-truth for a pre-audio barge-in, got ${checks.show(heard)}`)
      checks.checkConversationSequence(await driver.dumpConversation(), [assistant(GREETING_TEXT), user(text)])
    },
    requiresReference: true,
    tags: ['interruption'],
  },
  {
    name: 'speech_cancel',
    description: 'The brain cancels its own unit mid-play, reads its Finalize, and speaks again on the same turn.',
    run: async (context) => {
      const driver = await context.connect()
      // Only its first words were heard, so the brain must take it for interrupted.
      driver.heardOnCancel = (unit) => unit.texts[0] ?? ''
      await driver.startSession()
      const text = `${CANCEL_PREFIX}the answer is 42`
      const turn = await driver.userSays(text)
      checks.checkCompleted(turn)
      checks.checkBracketsClosed(turn)
      checks.checkWatermarkNotEchoed(driver)
      const [cut, correction] = turn.units
      checks.require(
        turn.units.length === 2 && cut !== undefined && correction !== undefined,
        `expected the cancelled unit and its correction, saw ${turn.units.length} units`,
      )
      const cancels = driver.cancels.map(({ speechId }) => Number(speechId))
      checks.require(
        cut.cancelled && checks.same(cancels, [cut.speechId]),
        `expected one SpeechCancel for unit ${cut.speechId}, saw ${checks.show(cancels)}`,
      )
      // By the order of the messages: two may come at the same moment of the clock.
      const ofCut = driver.log.flatMap(({ frame }) =>
        'speechId' in frame && Number(frame.speechId) === cut.speechId ? [frame.frame] : [])
      const closedAt = ofCut.findIndex((frame) => frame === 'SpeechCancelFrame' || frame === 'SpeechEndFrame')
      checks.require(
        !ofCut.slice(closedAt + 1).some((frame) => frame === 'SpeechChunkFrame' || frame === 'SpeechEndFrame'),
        `unit ${cut.speechId} sent frames after its SpeechCancel — a cancel closes the unit`,
      )
      checks.require(
        correction.text === CANCEL_CORRECTION,
        `the unit after the cancel said ${checks.show(correction.text)}, not ${checks.show(CANCEL_CORRECTION)}`,
      )
      const state = await driver.dumpConversation()
      const cancelled = checks.field(state, 'cancelled')
      checks.require(
        checks.same(cancelled, [
          { speech_id: cut.speechId, heard: CANCEL_OPENING, generated: `${CANCEL_OPENING}the answer is 42. ` },
        ]),
        `cancel_speech returned ${checks.show(cancelled)}, not the unit's Finalize`,
      )
      checks.checkConversationSequence(state, [
        assistant(GREETING_TEXT), user(text), assistant(CANCEL_OPENING), assistant(CANCEL_CORRECTION),
      ])
    },
    requiresReference: true,
    tags: ['interruption'],
  },
  {
    name: 'action_dispatch',
    description: 'UI action fired by the brain arrives as a ui-command with a nested payload.',
    run: async (context) => {
      const driver = await begin(context)
      checks.checkCompleted(await driver.userSays(`${DO_PREFIX}open_panel`))
      const fired = (await driver.collectUiCommands()).filter(({ command }) => command === 'open_panel')
      checks.require(fired.length === 1, `expected exactly one 'open_panel' ui-command, saw ${fired.length}`)
      const payload = checks.field(fired[0], 'payload')
      checks.require(checks.same(payload, { foo: 'bar' }), `ui-command payload is not the action's fields: ${checks.show(payload)}`)
    },
    requiresReference: true,
    tags: [],
  },
  {
    name: 'app_message_delivery',
    description: 'A non-responding app message reaches on_rtvi.',
    run: async (context) => {
      const driver = await begin(context)
      await driver.sendClientMessage('cart_opened', { page: 'checkout' })
      const events = checks.listIn(await driver.dumpConversation(), 'app_messages')
      const matched = events.filter((event) => checks.field(event, 'name') === 'cart_opened')
      checks.require(
        matched.length === 1 && checks.same(checks.field(matched[0], 'data'), { page: 'checkout' }),
        `client message 'cart_opened' not delivered to the brain: ${checks.show(events)}`,
      )
    },
    requiresReference: true,
    tags: [],
  },
  {
    name: 'user_idle',
    description: 'Idle trigger opens a turn; on_user_idle re-engages, no phantom user turn recorded.',
    run: async (context) => {
      const driver = await begin(context)
      const turn = await driver.userIdle({ level: 2, idleMs: 30_000 })
      checks.checkSpoke(turn)
      checks.checkCompleted(turn)
      checks.checkBracketsClosed(turn)
      const nudge = `${IDLE_NUDGE} 2`
      checks.require(
        turn.text === nudge,
        `idle nudge ${checks.show(turn.text)} != ${checks.show(nudge)} (escalation level not carried?)`,
      )
      checks.checkConversationSequence(await driver.dumpConversation(), [assistant(GREETING_TEXT), assistant(nudge)])
    },
    requiresReference: true,
    tags: ['initiation'],
  },
  {
    name: 'app_message_never_speaks',
    description: 'An app message is delivered but never takes the floor.',
    run: async (context) => {
      const driver = await begin(context)
      const before = checks.field(await driver.dumpConversation(), 'messages')
      await driver.sendClientMessage('form_submitted', { field: 'email' })
      const after = checks.field(await driver.dumpConversation(), 'messages')
      checks.require(checks.same(after, before), `an app message changed the context: ${checks.show(before)} → ${checks.show(after)}`)
    },
    requiresReference: true,
    tags: ['initiation'],
  },
]
