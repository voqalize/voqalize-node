/**
 * The one implementation of `Session`, with what only the SDK may call. The requests it waits for
 * live here, because they end with the socket.
 */
import type { ActionValue } from '../actions.ts'
import type { Finalize, TurnStep } from '../events.ts'
import { RequestRejected, TimeoutError, Unsupported, WireError } from '../errors.ts'
import { REQUEST_TIMEOUT_MS, type Session } from '../session.ts'
import type { Config } from '../wire/config.ts'
import {
  ConfigureFrame,
  EndFrame,
  RTVIFrame,
  SpeechCancelFrame,
  SpeechEndFrame,
  TurnStepFrame,
  type ResponseFrame,
  type SessionStartFrame,
} from '../wire/frames.ts'
import { Capability, RTVIType } from '../wire/vocabulary.ts'
import type { Clock } from './clock.ts'
import { checkConfig, copyConfig, namesAString } from './config-rules.ts'
import { currentCall } from './context.ts'
import { idForLog } from './log-text.ts'
import { log } from './logger.ts'
import { pyRepr } from './py-repr.ts'
import { refusedInit } from './refused-init.ts'
import { attempt, isAbortError, UNPRINTABLE } from './safe-text.ts'
import type { Emitter } from './runner.ts'
import { abortError, raceAbort } from './turn.ts'

/** How many finished pieces of speech `cancelSpeech` can still answer for. */
export const SETTLED_KEPT = 64
/** For how many turns `reportStep` still knows when they began. */
export const TURNS_REMEMBERED = 32

/** The messages a brain may send. The app originates the others. Sorted, as the error lists them. */
const RTVI_TO_APP: readonly RTVIType[] = [
  RTVIType.ERROR_RESPONSE,
  RTVIType.SERVER_MESSAGE,
  RTVIType.SERVER_RESPONSE,
  RTVIType.UI_COMMAND,
  RTVIType.UI_JOB_GROUP,
]

/**
 * What the app passed, as an object of the session's own. Python throws for the same values, so a
 * session never starts on them; Node also closes the call. An empty text is an empty object there too. A list is refused here,
 * also an empty one or a list of pairs, which Python's `dict()` takes by accident.
 */
function initOf(init: unknown): Record<string, unknown> {
  if (init === '') return {}
  if (typeof init !== 'object' || init === null || Array.isArray(init)) {
    const kind = init === null ? 'null' : Array.isArray(init) ? 'an array' : `a ${typeof init}`
    throw refusedInit(new TypeError(`a session's init must be a JSON object, not ${kind}`))
  }
  return { ...init }
}

/** The first of a step's numbers that is none, by name. Times may have a fraction, which is rounded away. */
function notWhole(step: TurnStep, turnId: number): string | null {
  const { durationMs, startMs, firstOutputMs, counts } = step
  if (!Number.isInteger(turnId)) return 'turnId'
  if (typeof durationMs !== 'number') return 'durationMs'
  if (startMs != null && typeof startMs !== 'number') return 'startMs'
  if (firstOutputMs != null && typeof firstOutputMs !== 'number') return 'firstOutputMs'
  for (const [name, count] of Object.entries(counts ?? {})) {
    if (typeof count !== 'bigint' && !Number.isInteger(count)) return `counts[${pyRepr(name)}]`
  }
  return null
}

export class SessionCore implements Session {
  readonly id: string
  readonly agentId: string | null
  readonly init: Record<string, unknown>
  readonly initJson: string
  readonly capabilities: ReadonlySet<Capability>

  readonly #emitter: Emitter
  readonly #clock: Clock
  #ended = false
  /** The session closes: `discardPending` ran. */
  #closing = false
  /** No answer can arrive any more. */
  #unreachable = false
  #speechSeq = 0
  #requestSeq = 0
  /** Speech that began and has no Finalize yet. */
  readonly #open = new Set<number>()
  /** Of those, the ones taken back: nothing more of them is sent. */
  readonly #cancelled = new Set<number>()
  /** Of those, the ones whose end the brain already yielded. */
  readonly #endWithheld = new Set<number>()
  /** The latest Finalizes, for a cancel that comes after the speech has played. */
  readonly #settled = new Map<number, Finalize>()
  readonly #finals = new Map<number, PromiseWithResolvers<Finalize>>()
  readonly #answers = new Map<bigint, PromiseWithResolvers<ResponseFrame>>()
  /** When the message of each recent turn arrived, by `clock.now()`. */
  readonly #turnBegan = new Map<number, number>()

  /** Throws a `TypeError` when `init` is not an object. */
  constructor(options: {
    readonly start: SessionStartFrame
    readonly agentId: string | null
    readonly emitter: Emitter
    readonly clock: Clock
  }) {
    this.id = options.start.sessionId
    this.agentId = options.agentId
    this.init = initOf(options.start.init)
    this.initJson = options.start.initJson
    this.capabilities = options.start.capabilities
    this.#emitter = options.emitter
    this.#clock = options.clock
  }

  get canCancelSpeech(): boolean {
    return this.capabilities.has(Capability.SPEECH_CANCEL)
  }

  get canConfigureStrings(): boolean {
    return this.capabilities.has(Capability.STRING_CONFIG)
  }

  get canReportSteps(): boolean {
    return this.capabilities.has(Capability.TURN_STEPS)
  }

  get canRedial(): boolean {
    return this.capabilities.has(Capability.REDIAL)
  }

  get canLate(): boolean {
    return this.capabilities.has(Capability.LATE)
  }

  dispatch(action: ActionValue): void {
    if (action?.type !== 'action') throw new TypeError('dispatch takes an action: call what defineAction returned, with its fields')
    this.sendRtvi(RTVIType.UI_COMMAND, { command: action.command, payload: action.payload })
  }

  sendRtvi(type: RTVIType, data?: unknown, options: { readonly id?: string | null | undefined } = {}): void {
    if (!RTVI_TO_APP.includes(type)) {
      throw new WireError(
        `a brain may not send RTVI ${pyRepr(type)}: the app originates it. ` +
          `Sendable types are [${RTVI_TO_APP.map(pyRepr).join(', ')}].`,
      )
    }
    const turnId = currentCall()?.turnId ?? null
    this.#emitter.send(new RTVIFrame({ type, data, id: options.id, turnId: turnId === null ? null : BigInt(turnId) }))
  }

  end(reason = 'agent_ended'): void {
    if (this.#ended) return
    this.#ended = true
    log.info(`session ${idForLog(this.id)}: ending (reason=${reason})`)
    this.#emitter.send(new EndFrame())
  }

  configure(config: Config, options: { readonly signal?: AbortSignal | undefined } = {}): Promise<void> {
    return this.#handOut('configure', this.#configure(config, options.signal))
  }

  async #configure(config: Config, signal: AbortSignal | undefined): Promise<void> {
    checkConfig(config)
    if (!this.canConfigureStrings && namesAString(config)) throw new Unsupported('configure', Capability.STRING_CONFIG)
    if (!this.canRedial && config.redial?.enabled) throw new Unsupported('configure', Capability.REDIAL)
    if (!this.canLate && config.late != null) throw new Unsupported('configure', Capability.LATE)
    if (signal?.aborted) throw abortError('configure: aborted before it was sent', signal.reason)
    if (this.#unreachable) throw abortError('configure: the connection of this call is closed, so no answer can come')

    const requestId = BigInt(++this.#requestSeq)
    const answer = deferred<ResponseFrame>()
    this.#answers.set(requestId, answer)
    this.#emitter.send(new ConfigureFrame({ requestId, config: copyConfig(config) }))
    let response: ResponseFrame
    try {
      response = await this.#within(answer.promise, signal, () => new TimeoutError(
        `configure: Voqalize did not answer within ${REQUEST_TIMEOUT_MS / 1000}s, so whether it applied is unknown`,
      ))
    } finally {
      this.#answers.delete(requestId)
    }
    if (!response.accepted) throw new RequestRejected('configure', response.detail, response.code)
  }

  cancelSpeech(
    speechId: number | null,
    options: { readonly signal?: AbortSignal | undefined } = {},
  ): Promise<Finalize> {
    return this.#handOut('cancel_speech', this.#cancelSpeech(speechId, options.signal))
  }

  async #cancelSpeech(speechId: number | null, signal: AbortSignal | undefined): Promise<Finalize> {
    if (!this.canCancelSpeech) throw new Unsupported('cancel_speech', Capability.SPEECH_CANCEL)
    if (speechId == null) {
      throw new RangeError(
        'cancel_speech: this SpeechStart has no speech_id yet. The SDK writes it when it consumes the yield, ' +
          'so cancel after `yield start`.',
      )
    }
    const settled = this.#settled.get(speechId)
    if (settled !== undefined) return settled
    if (!this.#open.has(speechId)) {
      throw new RangeError(
        speechId > 0 && speechId <= this.#speechSeq
          ? `cancel_speech: speech ${speechId} finalized more than ${SETTLED_KEPT} units ago, ` +
              'and its Finalize went to on_finalize'
          : `cancel_speech: speech ${speechId} was never opened by this session`,
      )
    }
    if (signal?.aborted) throw abortError('cancel_speech: aborted before it was sent', signal.reason)
    if (this.#unreachable) throw abortError('cancel_speech: the connection of this call is closed, so no answer can come')

    // Shared by everyone who waits for this speech; each has a time limit of its own.
    let final = this.#finals.get(speechId)
    if (final === undefined) this.#finals.set(speechId, (final = deferred<Finalize>()))
    if (!this.#cancelled.has(speechId)) {
      this.#cancelled.add(speechId)
      this.#emitter.send(new SpeechCancelFrame({ speechId: BigInt(speechId) }))
    }
    return this.#within(final.promise, signal, () => {
      // Nobody answered, so the speech counts as open again, and an end held back must close it.
      this.#cancelled.delete(speechId)
      if (this.#endWithheld.delete(speechId)) this.#emitter.send(new SpeechEndFrame({ speechId: BigInt(speechId) }))
      return new TimeoutError(
        `cancel_speech: Voqalize did not finalize speech ${speechId} within ${REQUEST_TIMEOUT_MS / 1000}s`,
      )
    })
  }

  reportStep(step: TurnStep, options: { readonly turnId?: number | null | undefined } = {}): void {
    if (!this.canReportSteps) throw new Unsupported('report_step', Capability.TURN_STEPS)
    const turnId = options.turnId ?? currentCall()?.turnId ?? null
    if (turnId === null) {
      throw new RangeError(
        'report_step was called outside a turn without a turn_id; pass the turn the step belongs to.',
      )
    }
    // As for anything else the wire cannot carry: the step is lost, not the turn that reports it. Here
    // and not in the codec, because `Math.round` and `BigInt` turn true into 1.
    const wrong = notWhole(step, turnId)
    if (wrong !== null) {
      log.error(`session ${idForLog(this.id)}: a step was not sent: ${wrong} must be a whole number`)
      return
    }
    const durationMs = Math.round(step.durationMs)
    let startMs = step.startMs
    if (startMs == null) {
      const began = this.#turnBegan.get(turnId)
      if (began === undefined) {
        throw new RangeError(
          `report_step: turn ${turnId} began too long ago to place the step; give its start_ms.`,
        )
      }
      startMs = Math.max(0, Math.round(this.#clock.now() - began) - durationMs)
    }
    const counts = Object.fromEntries(Object.entries(step.counts ?? {}).map(([name, count]) => [name, BigInt(count)]))
    this.#emitter.send(new TurnStepFrame({
      turnId: BigInt(turnId),
      kind: step.kind,
      name: step.name,
      provider: step.provider,
      startMs: Math.round(startMs),
      durationMs,
      firstOutputMs: step.firstOutputMs == null ? null : Math.round(step.firstOutputMs),
      counts,
    }))
  }

  background(promise: Promise<unknown>): void {
    Promise.resolve(promise).catch((error: unknown) => {
      if (isAbortError(error)) log.debug(`session ${idForLog(this.id)}: background work was aborted`, error)
      else log.error(`session ${idForLog(this.id)}: background work failed`, error)
    })
  }

  /** `work`, or the error of `onTimeout` after the time limit, or an `AbortError` once `signal` aborts. */
  async #within<T>(work: Promise<T>, signal: AbortSignal | undefined, onTimeout: () => Error): Promise<T> {
    const late = deferred<never>()
    const timer = this.#clock.setTimer(() => late.reject(onTimeout()), REQUEST_TIMEOUT_MS)
    const either = Promise.race([work, late.promise])
    // After an abort nobody looks at it any more.
    either.catch(() => {})
    try {
      return await (signal === undefined ? either : raceAbort(signal, either))
    } finally {
      timer.cancel()
    }
  }

  /** A forgotten `await` must not end the process, nor hide that the request failed. */
  #handOut<T>(op: string, work: Promise<T>): Promise<T> {
    work.catch((error: unknown) => {
      const line = `session ${idForLog(this.id)}: ${op} failed: ${attempt(() => String(error), UNPRINTABLE)}`
      if (isAbortError(error)) log.debug(line)
      else log.warning(line)
    })
    return work
  }

  // ─── For BrainAdapter only ────────────────────────────────────────────────

  /** A turn's message arrived now: where the times of its steps count from. */
  beganTurn(turnId: number): void {
    this.#turnBegan.set(turnId, this.#clock.now())
    dropOldest(this.#turnBegan, TURNS_REMEMBERED)
  }

  /** The id of a new piece of speech, from 1 up. It counts as open until `settleUnit`. */
  nextSpeechId(): number {
    this.#open.add(++this.#speechSeq)
    return this.#speechSeq
  }

  /** Whether nothing more of this speech may be sent: it was cancelled, or its Finalize came. */
  isClosed(speechId: number): boolean {
    return this.#cancelled.has(speechId) || !this.#open.has(speechId)
  }

  /** The brain ended a cancelled speech. Its end is sent after all if the cancel gets no answer. */
  withholdEnd(speechId: number): void {
    if (this.#cancelled.has(speechId) && this.#open.has(speechId)) this.#endWithheld.add(speechId)
  }

  /** The Finalize of a speech came. Call it before `onFinalize`, which may cancel that same speech. */
  settleUnit(fin: Finalize): void {
    const { speechId } = fin
    this.#open.delete(speechId)
    this.#cancelled.delete(speechId)
    this.#endWithheld.delete(speechId)
    this.#settled.set(speechId, fin)
    dropOldest(this.#settled, SETTLED_KEPT)
    this.#finals.get(speechId)?.resolve(fin)
    this.#finals.delete(speechId)
  }

  /** Voqalize answered a `configure`. An answer that nobody waits for is ignored. */
  settleResponse(frame: ResponseFrame): void {
    const answer = this.#answers.get(frame.requestId)
    if (answer === undefined) {
      log.warning(`session ${idForLog(this.id)}: answer to request ${frame.requestId} arrived with nobody waiting`)
      return
    }
    this.#answers.delete(frame.requestId)
    answer.resolve(frame)
  }

  /**
   * The session closes: every wait rejects with an `AbortError`. One that begins later, in `onSessionEnd`, has its
   * own time limit, as in Python, unless the connection is gone.
   */
  discardPending(): void {
    this.#closing = true
    for (const wait of [...this.#answers.values(), ...this.#finals.values()]) wait.reject(closedError())
    this.#answers.clear()
    this.#finals.clear()
  }

  /**
   * The connection is gone. A request that begins from now on fails at once, where Python waits for its
   * time limit. Those that wait already fail when the session closes, after its turns were cut, or now
   * when it closes already.
   */
  disconnected(): void {
    this.#unreachable = true
    if (this.#closing) this.discardPending()
  }
}

/** A promise to settle from outside. Its failure is never unhandled, also when nobody waits. */
function deferred<T>(): PromiseWithResolvers<T> {
  const made = Promise.withResolvers<T>()
  made.promise.catch(() => {})
  return made
}

const closedError = (): Error => abortError('the session has ended')

function dropOldest(map: Map<number, unknown>, kept: number): void {
  for (const key of map.keys()) {
    if (map.size <= kept) return
    map.delete(key)
  }
}
