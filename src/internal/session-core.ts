/**
 * The one implementation of `Session`, with what only the SDK may call. The requests it waits for
 * live here, because they end with the socket.
 */
import type { ActionValue } from '../actions.ts'
import type { Finalize, TurnStep } from '../events.ts'
import type { Session } from '../session.ts'
import type { Config } from '../wire/config.ts'
import type { ResponseFrame, SessionStartFrame } from '../wire/frames.ts'
import { Capability, type RTVIType } from '../wire/vocabulary.ts'
import type { Clock } from './clock.ts'
import { notImplemented } from './not-implemented.ts'
import type { Emitter } from './runner.ts'

/** How many finished pieces of speech `cancelSpeech` can still answer for. */
export const SETTLED_KEPT = 64
/** For how many turns `reportStep` still knows when they began. */
export const TURNS_REMEMBERED = 32

/**
 * What the app passed, as an object of the session's own. Python throws for the same values, so a
 * session never starts on them. An empty text is an empty object there too. A list is refused here,
 * also an empty one or a list of pairs, which Python's `dict()` takes by accident.
 */
function initOf(init: unknown): Record<string, unknown> {
  if (init === '') return {}
  if (typeof init !== 'object' || init === null || Array.isArray(init)) {
    throw new TypeError(`a session's init must be a JSON object, not ${init === null ? 'null' : Array.isArray(init) ? 'an array' : `a ${typeof init}`}`)
  }
  return { ...init }
}

export class SessionCore implements Session {
  readonly id: string
  readonly agentId: string | null
  readonly init: Record<string, unknown>
  readonly initJson: string
  readonly capabilities: ReadonlySet<Capability>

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

  dispatch(_action: ActionValue): void {
    notImplemented('Session.dispatch', 1)
  }

  sendRtvi(_type: RTVIType, _data?: unknown, _options: { readonly id?: string | null | undefined } = {}): void {
    notImplemented('Session.sendRtvi', 1)
  }

  end(_reason = 'agent_ended'): void {
    notImplemented('Session.end', 1)
  }

  configure(_config: Config, _options: { readonly signal?: AbortSignal | undefined } = {}): Promise<void> {
    return notImplemented('Session.configure', 1)
  }

  cancelSpeech(
    _speechId: number | null,
    _options: { readonly signal?: AbortSignal | undefined } = {},
  ): Promise<Finalize> {
    return notImplemented('Session.cancelSpeech', 1)
  }

  reportStep(_step: TurnStep, _options: { readonly turnId?: number | null | undefined } = {}): void {
    notImplemented('Session.reportStep', 1)
  }

  background(_promise: Promise<unknown>): void {
    notImplemented('Session.background', 1)
  }

  // ─── For BrainAdapter only ────────────────────────────────────────────────

  /** A turn's message arrived now: where the times of its steps count from. */
  beganTurn(_turnId: number): void {
    notImplemented('SessionCore.beganTurn', 1)
  }

  /** The id of a new piece of speech, from 1 up. It counts as open until `settleUnit`. */
  nextSpeechId(): number {
    return notImplemented('SessionCore.nextSpeechId', 1)
  }

  /** Whether nothing more of this speech may be sent: it was cancelled, or its Finalize came. */
  isClosed(_speechId: number): boolean {
    return notImplemented('SessionCore.isClosed', 1)
  }

  /** The brain ended a cancelled speech. Its end is sent after all if the cancel gets no answer. */
  withholdEnd(_speechId: number): void {
    notImplemented('SessionCore.withholdEnd', 1)
  }

  /** The Finalize of a speech came. Call it before `onFinalize`, which may cancel that same speech. */
  settleUnit(_fin: Finalize): void {
    notImplemented('SessionCore.settleUnit', 1)
  }

  /** Voqalize answered a `configure`. An answer that nobody waits for is ignored. */
  settleResponse(_frame: ResponseFrame): void {
    notImplemented('SessionCore.settleResponse', 1)
  }

  /** The session closes: every wait rejects with an `AbortError`. */
  discardPending(): void {
    notImplemented('SessionCore.discardPending', 1)
  }
}
