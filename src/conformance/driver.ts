import type { Clock, Timer } from '../internal/clock.ts'
import { handled } from '../internal/promises.ts'
import { errorMessage, isA } from '../internal/safe-text.ts'
import { systemClock } from '../internal/system-clock.ts'
import {
  CancelFrame,
  EndFrame,
  ErrorFrame,
  FinalizeFrame,
  InterruptionFrame,
  ResponseFrame,
  RTVIFrame,
  SessionStartFrame,
  UserIdleFrame,
  UserMessageFrame,
  type ConfigureFrame,
  type ConfigureRequest,
  type Frame,
  type SpeechCancelFrame,
  type TurnStepFrame,
} from '../wire/frames.ts'
import { WireSerializer } from '../wire/serializer.ts'
import { Capability, ErrorCode, RTVIType } from '../wire/vocabulary.ts'
import type { DirectConnection } from './connection.ts'
import { ConformanceError, ConnectionClosed, named } from './errors.ts'
import { CONFORMANCE_DUMP_EVENT, CONFORMANCE_STATE_ACTION } from './reference.ts'

/** The turn of the brain's opening line. */
export const GREETING_TURN = 1

/** One message from the brain, and when it came. */
export interface Recorded {
  readonly frame: Frame
  /** When it came, in milliseconds since the driver was opened. */
  readonly atMs: number
}

/** One piece of speech as the driver saw it. */
export class SpeechObs {
  readonly speechId: number
  /** The id as it came: a number rounds those above 2^53. @internal */
  wireId: bigint
  /** When it began, in milliseconds since the driver was opened. */
  readonly startedMs: number
  /** Whether it is over. */
  ended: boolean
  /** When it ended, or null. */
  endedMs: number | null
  /** Its chunks. */
  readonly texts: string[]
  /** When each chunk came. */
  readonly textTimesMs: number[]
  /** Whether the brain took it back. */
  cancelled: boolean

  constructor(fields: {
    readonly speechId: number
    readonly startedMs: number
    readonly ended?: boolean | undefined
    readonly endedMs?: number | null | undefined
    readonly texts?: string[] | undefined
    readonly textTimesMs?: number[] | undefined
    readonly cancelled?: boolean | undefined
  }) {
    this.speechId = fields.speechId
    this.wireId = Number.isInteger(fields.speechId) ? BigInt(fields.speechId) : 0n
    this.startedMs = fields.startedMs
    this.ended = fields.ended ?? false
    this.endedMs = fields.endedMs ?? null
    this.texts = fields.texts ?? []
    this.textTimesMs = fields.textTimesMs ?? []
    this.cancelled = fields.cancelled ?? false
  }

  /** All of its words. */
  get text(): string {
    return this.texts.join('')
  }

  /** Whether it had any chunk. */
  get spoke(): boolean {
    return this.texts.length > 0
  }
}

/** One turn as the driver saw it so far. */
export class TurnObs {
  readonly turnId: number
  /** Its pieces of speech, in order. */
  readonly units: SpeechObs[]
  /** The ids of those that the driver has told the brain the heard text of. */
  readonly finalized: Set<number>

  constructor(fields: {
    readonly turnId: number
    readonly units?: SpeechObs[] | undefined
    readonly finalized?: Set<number> | undefined
  }) {
    this.turnId = fields.turnId
    this.units = fields.units ?? []
    this.finalized = fields.finalized ?? new Set()
  }

  /** Whether the brain has spoken and ended every piece of speech it began. */
  get completed(): boolean {
    return this.units.length > 0 && this.units.every((unit) => unit.ended)
  }

  /** The piece of speech with this id, or undefined. */
  unit(speechId: number): SpeechObs | undefined {
    return this.units.find((unit) => unit.speechId === speechId)
  }
}

/** One turn that the driver has played. */
export class Turn {
  readonly turnId: number
  /** Its pieces of speech, in order. */
  readonly units: readonly SpeechObs[]
  /** Whether the brain ended every piece of speech it began. */
  readonly completed: boolean
  /** Whether the driver talked over it. */
  readonly interrupted: boolean
  /**
   * What the caller heard of the speech that was cut. Empty when it was cut before any sound, null
   * when nothing was.
   */
  readonly heard: string | null

  constructor(fields: {
    readonly turnId: number
    readonly units: readonly SpeechObs[]
    readonly completed: boolean
    readonly interrupted?: boolean | undefined
    readonly heard?: string | null | undefined
  }) {
    this.turnId = fields.turnId
    this.units = fields.units
    this.completed = fields.completed
    this.interrupted = fields.interrupted ?? false
    this.heard = fields.heard ?? null
  }

  /** Everything that was said, with a space between two pieces of speech. */
  get text(): string {
    return this.units
      .filter((unit) => unit.spoke)
      .map((unit) => unit.text)
      .join(' ')
  }
}

/** The options of `VoqalizeDriver`. */
export interface VoqalizeDriverOptions {
  /** The id of the call. */
  readonly sessionId: string
  /** How long to wait for the brain, 5000 by default. */
  readonly defaultTimeoutMs?: number | undefined
  /** For how long the brain must send nothing to count as done, 250 by default. */
  readonly quietForMs?: number | undefined
}

/**
 * Plays Voqalize's side of one call, so that you can test a brain without a voice.
 *
 * ```ts
 * await using context = new ScenarioContext(url, { privateKeyPem })
 * const driver = await context.connect()
 * await driver.startSession()
 * const turn = await driver.userSays('hi')
 * await driver.endSession()
 * ```
 */
export class VoqalizeDriver {
  readonly sessionId: string
  defaultTimeoutMs: number
  quietForMs: number
  /** Everything the brain sent, in order. */
  readonly log: Recorded[]
  /** The brain's messages to the app. */
  readonly rtvi: RTVIFrame[]
  /** The brain's actions, as `{ command, payload }`. */
  readonly uiCommands: Record<string, unknown>[]
  /** The errors that the brain reported. */
  readonly errors: ErrorFrame[]
  /** The brain's requests for other settings. */
  readonly requests: ConfigureRequest[]
  /** Requests to refuse: the reason, by the request's name, such as `'configure'`. */
  readonly reject: Map<string, string>
  /** The kind of each refusal, by the request's name. */
  readonly rejectCodes: Map<string, ErrorCode>
  /** The names of the requests to leave without an answer. */
  readonly withhold: Set<string>
  /** What this Voqalize can do. Change it before `startSession` to play an older one. */
  readonly capabilities: Set<Capability>
  /** Each time the brain took speech back. */
  readonly cancels: SpeechCancelFrame[]
  /** The steps that the brain reported. */
  readonly steps: TurnStepFrame[]
  /** Chooses what was heard of speech that the brain takes back. All of it by default. */
  heardOnCancel: (unit: SpeechObs) => string
  /** The turns so far, by their id. */
  readonly turns: Map<number, TurnObs>

  readonly #connection: DirectConnection
  readonly #codec = new WireSerializer()
  #clock: Clock = systemClock
  #openedAt = 0
  /** The start of the call is turn 1, so the first thing the caller says is turn 2. */
  #lastTurn = GREETING_TURN
  /** The turn of each piece of speech: only its start names the turn. */
  readonly #turnOf = new Map<bigint, TurnObs>()
  /** The same as `finalized` of each turn, with the ids as they came. */
  readonly #told = new WeakMap<TurnObs, Set<bigint>>()
  /** Whoever waits for the brain's next message. Told true when one came. */
  readonly #waiting = new Set<(came: boolean) => void>()
  #reader: Promise<void> = Promise.resolve()
  /** The connection is closed, and everything it delivered has been read. */
  #closed = false
  #closing = false
  #closeCode: number | null = null
  /** What the brain sent that nobody can read. Whoever waits is told, or else `close`. */
  #fault: Error | null = null
  #faultTold = false
  /** How many questions of `dumpConversation` have no answer yet. */
  #owed = 0

  constructor(connection: DirectConnection, options: VoqalizeDriverOptions) {
    this.#connection = connection
    this.sessionId = options.sessionId
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 5_000
    this.quietForMs = options.quietForMs ?? 250
    this.log = []
    this.rtvi = []
    this.uiCommands = []
    this.errors = []
    this.requests = []
    this.reject = new Map()
    this.rejectCodes = new Map()
    this.withhold = new Set()
    this.capabilities = new Set(Object.values(Capability))
    this.cancels = []
    this.steps = []
    this.heardOnCancel = (unit) => unit.text
    this.turns = new Map()
  }

  /** The same with a clock. @internal */
  static withClock(clock: Clock, ...args: ConstructorParameters<typeof VoqalizeDriver>): VoqalizeDriver {
    const driver = new VoqalizeDriver(...args)
    driver.#clock = clock
    return driver
  }

  /** The code with which the brain closed the connection, or null. */
  get closeCode(): number | null {
    return this.#closeCode
  }

  /** Connects. */
  open(): Promise<void> {
    return handled(this.#open())
  }

  /**
   * Disconnects, without ending the call first. Rejects when the brain sent something that is no message, and
   * nothing before has said so.
   */
  close(): Promise<void> {
    return handled(this.#close())
  }

  /** The id for one more turn. */
  nextTurn(): number {
    return ++this.#lastTurn
  }

  /** Starts the call. Returns the brain's opening line, or null when it says nothing in time. */
  startSession(
    options: {
      /** What your backend passed for the call. */
      readonly init?: Readonly<Record<string, unknown>> | null | undefined
      /** Whether to tell the brain that the line was heard. True by default. */
      readonly finalizeGreeting?: boolean | undefined
      /** How long to wait for it, 3000 by default. */
      readonly greetingTimeoutMs?: number | undefined
      readonly quietForMs?: number | undefined
    } = {},
  ): Promise<Turn | null> {
    return handled(this.#startSession(options))
  }

  /** The caller says this. Returns the brain's answer. */
  userSays(
    text: string,
    options: {
      readonly timeoutMs?: number | undefined
      /** Whether to tell the brain that the answer was heard. True by default. */
      readonly finalize?: boolean | undefined
      readonly quietForMs?: number | undefined
      /** The language that it was heard in, as a tag. */
      readonly language?: string | undefined
    } = {},
  ): Promise<Turn> {
    const turnId = this.nextTurn()
    return handled(this.#answer(new UserMessageFrame({ turnId: BigInt(turnId), text, language: options.language }), turnId, options))
  }

  /** The caller has been silent. Returns what the brain says to that. */
  userIdle(
    options: {
      /** 1 by default. */
      readonly level?: number | undefined
      /** 30000 by default. */
      readonly idleMs?: number | undefined
      readonly timeoutMs?: number | undefined
      /** Whether to tell the brain that the answer was heard. True by default. */
      readonly finalize?: boolean | undefined
      readonly quietForMs?: number | undefined
    } = {},
  ): Promise<Turn> {
    const { level = 1, idleMs = 30_000 } = options
    const turnId = this.nextTurn()
    return handled(this.#answer(new UserIdleFrame({ turnId: BigInt(turnId), level, idleMs }), turnId, options))
  }

  /** The caller says this, then talks over the answer. */
  bargeIn(
    text: string,
    options: {
      /** How long after the first words, 150 by default. */
      readonly speakDelayMs?: number | undefined
      /** Whether to wait until the brain speaks. True by default. */
      readonly waitForSpeech?: boolean | undefined
      /** Whether to wait until the brain has written the whole answer. False by default. */
      readonly waitForComplete?: boolean | undefined
      /** What the caller heard of it. By default, what had come before the interruption. */
      readonly heardPrefix?: string | null | undefined
      /** How many times to interrupt, 1 by default. */
      readonly interrupts?: number | undefined
      readonly timeoutMs?: number | undefined
    } = {},
  ): Promise<Turn> {
    return handled(this.#bargeIn(text, options))
  }

  /** Sends one message from the app. */
  sendRtvi(
    type: RTVIType,
    data: unknown = null,
    options: { readonly id?: string | null | undefined } = {},
  ): Promise<void> {
    return handled(this.#send(new RTVIFrame({ type, data, id: options.id })))
  }

  /** Sends one event from the app, which `AppEvents` reads. */
  sendUiEvent(event: string, payload: Readonly<Record<string, unknown>> = {}): Promise<void> {
    return this.sendRtvi(RTVIType.UI_EVENT, { event, payload })
  }

  /** Sends one message as the app's `sendClientMessage` does. */
  sendClientMessage(type: string, data: Readonly<Record<string, unknown>> = {}): Promise<void> {
    return this.sendRtvi(RTVIType.CLIENT_MESSAGE, { t: type, d: data })
  }

  /** Waits for the brain's actions, at least `minCount` in all. Returns every one so far. */
  collectUiCommands(
    options: {
      /** 1 by default. */
      readonly minCount?: number | undefined
      readonly timeoutMs?: number | undefined
    } = {},
  ): Promise<Record<string, unknown>[]> {
    const { minCount = 1, timeoutMs } = options
    return handled(this.until(() => this.uiCommands.length >= minCount, timeoutMs).then(() => [...this.uiCommands]))
  }

  /**
   * Asks the reference brain what it has recorded. A brain of yours does not answer this. Rejects with a `TimeoutError`
   * when no answer to this question comes.
   *
   * An answer does not say which question it is for, so they are matched by their order: while an earlier question has
   * no answer, the next one that comes is taken for that. So two things cannot be told apart. A brain that skips a
   * question looks as if it answers late, and its next answer does not count. And when a brain answers one question
   * twice, the second answer counts for the next question if it comes after that was asked.
   */
  dumpConversation(
    options: { readonly timeoutMs?: number | undefined } = {},
  ): Promise<Record<string, unknown>> {
    return handled(this.#dumpConversation(options.timeoutMs))
  }

  /** Ends the call and waits for the brain to disconnect. */
  endSession(options: { readonly timeoutMs?: number | undefined } = {}): Promise<void> {
    return handled(this.#send(new EndFrame()).then(() => this.waitClosed(options)).then(() => {}))
  }

  /** Ends the call at once, as when the caller's connection is lost. */
  sendCancel(reason: string | null = null): Promise<void> {
    return handled(this.#send(new CancelFrame({ reason })))
  }

  /** Waits for the brain to disconnect. Returns `closeCode`. */
  waitClosed(options: { readonly timeoutMs?: number | undefined } = {}): Promise<number | null> {
    return handled(this.until(() => this.#closed, options.timeoutMs).then(() => this.#closeCode))
  }

  /**
   * Looks again after every message of the brain, until `ready()` or until the time is over or the connection
   * closed. Whether it was ready. Rejects when the brain sent something that is no message. @internal
   */
  async until(ready: () => boolean, timeoutMs = this.defaultTimeoutMs): Promise<boolean> {
    const deadline = this.#clock.now() + timeoutMs
    for (;;) {
      if (ready()) return true
      this.#checkFault()
      const left = deadline - this.#clock.now()
      // Written this way round so that NaN ends it.
      if (this.#closed || !(left > 0)) return false
      await this.#arrival(left)
    }
  }

  // ─── Reading ───────────────────────────────────────────────────────────────

  async #open(): Promise<void> {
    await this.#connection.connect()
    this.#openedAt = this.#clock.now()
    this.#reader = this.#read()
  }

  async #close(): Promise<void> {
    this.#closing = true
    await this.#connection.close()
    await this.#reader
    if (!this.#faultTold) this.#checkFault()
  }

  /** Reads until the connection is closed. Never rejects. */
  async #read(): Promise<void> {
    while (!this.#closed) {
      let payload: Uint8Array
      try {
        payload = await this.#connection.recvPayload()
      } catch (error) {
        if (!this.#closing && isA(error, ConnectionClosed)) this.#closeCode = error.code
        this.#closed = true
        this.#wake()
        return
      }
      if (payload.length === 0) continue
      try {
        const frame = this.#decode(payload)
        if (frame !== null) await this.#take(frame)
      } catch (error) {
        // An answer that could not be sent any more is no fault. After a fault it goes on reading: the
        // connection must still be seen to close.
        if (!isA(error, ConnectionClosed)) this.#fault ??= error as Error
      }
      this.#wake()
    }
  }

  #wake(): void {
    for (const told of [...this.#waiting]) told(true)
  }

  #decode(payload: Uint8Array): Frame | null {
    try {
      return this.#codec.deserializeMessage(payload)
    } catch (error) {
      throw new ConformanceError(`the brain sent something that is no message of the wire: ${errorMessage(error)}`)
    }
  }

  #checkFault(): void {
    if (this.#fault === null) return
    this.#faultTold = true
    throw this.#fault
  }

  /** Records one message of the brain, and answers it where Voqalize does. */
  async #take(frame: Frame): Promise<void> {
    const atMs = this.#clock.now() - this.#openedAt
    this.log.push({ frame, atMs })
    switch (frame.frame) {
      case 'SpeechStartFrame': {
        const turn = this.#turn(Number(frame.turnId))
        const unit = new SpeechObs({ speechId: Number(frame.speechId), startedMs: atMs })
        unit.wireId = frame.speechId
        turn.units.push(unit)
        this.#turnOf.set(frame.speechId, turn)
        return
      }
      case 'SpeechChunkFrame': {
        const unit = this.#unit(frame.speechId)
        if (unit === undefined || unit.cancelled) return
        unit.texts.push(frame.text)
        unit.textTimesMs.push(atMs)
        return
      }
      case 'SpeechEndFrame': {
        const unit = this.#unit(frame.speechId)
        if (unit === undefined || unit.cancelled) return
        unit.ended = true
        unit.endedMs = atMs
        return
      }
      case 'SpeechCancelFrame':
        this.cancels.push(frame)
        if (this.capabilities.has(Capability.SPEECH_CANCEL)) await this.#cut(frame.speechId, atMs)
        return
      case 'RTVIFrame':
        this.rtvi.push(frame)
        if (frame.type === RTVIType.UI_COMMAND && isRecord(frame.data)) {
          this.uiCommands.push(frame.data)
          if (isState(frame.data)) this.#owed = Math.max(0, this.#owed - 1)
        }
        return
      case 'ErrorFrame':
        this.errors.push(frame)
        return
      case 'TurnStepFrame':
        this.steps.push(frame)
        return
      case 'ConfigureFrame':
        return this.#respond(frame)
    }
  }

  async #respond(frame: ConfigureFrame): Promise<void> {
    this.requests.push(frame)
    if (this.withhold.has('configure')) return
    const detail = this.reject.get('configure') ?? ''
    const code = detail === '' ? null : (this.rejectCodes.get('configure') ?? null)
    await this.#send(new ResponseFrame({ requestId: frame.requestId, accepted: detail === '', detail, code }))
  }

  /** The turn with this id, which begins to be one here if nobody has spoken in it yet. */
  #turn(turnId: number): TurnObs {
    let turn = this.turns.get(turnId)
    if (turn === undefined) this.turns.set(turnId, (turn = new TurnObs({ turnId })))
    return turn
  }

  #unit(speechId: bigint): SpeechObs | undefined {
    return this.#turnOf.get(speechId)?.units.find((unit) => unit.wireId === speechId)
  }

  /**
   * The brain takes speech back. As Voqalize, this stops all that is being said: what the turn said before it is
   * over, and what came after it was not heard. Each piece gets its one Finalize, the oldest first, and nothing
   * else is sent.
   */
  async #cut(speechId: bigint, atMs: number): Promise<void> {
    const turn = this.#turnOf.get(speechId)
    const unit = this.#unit(speechId)
    if (turn === undefined || unit === undefined) {
      const message = `SpeechCancel names speech ${speechId}, which this session never opened`
      return this.#send(new ErrorFrame({ code: ErrorCode.PROTOCOL, message, fatal: false }))
    }
    if (unit.cancelled || this.#isTold(turn, unit)) return
    const cancel = (each: SpeechObs): void => {
      each.cancelled = true
      if (each.ended) return
      each.ended = true
      each.endedMs = atMs
    }
    cancel(unit)
    const at = turn.units.indexOf(unit)
    for (const earlier of turn.units.slice(0, at)) {
      if (earlier.ended && !this.#isTold(turn, earlier)) await this.#finalize(turn, earlier, this.heardOnCancel(earlier))
    }
    await this.#finalize(turn, unit, this.heardOnCancel(unit))
    for (const later of turn.units.slice(at + 1)) {
      if (this.#isTold(turn, later)) continue
      cancel(later)
      await this.#finalize(turn, later, '')
    }
  }

  // ─── Sending and waiting ───────────────────────────────────────────────────

  async #send(frame: Frame): Promise<void> {
    await this.#connection.sendPayload(this.#codec.serialize(frame))
  }

  /** Tells the brain what was heard of one piece of speech. */
  async #finalize(turn: TurnObs, unit: SpeechObs, heardText: string): Promise<void> {
    const told = this.#told.get(turn) ?? new Set()
    this.#told.set(turn, told.add(unit.wireId))
    turn.finalized.add(unit.speechId)
    await this.#send(new FinalizeFrame({ speechId: unit.wireId, heardText }))
  }

  #isTold(turn: TurnObs, unit: SpeechObs): boolean {
    return this.#told.get(turn)?.has(unit.wireId) === true
  }

  /** The same for all of a turn that is over. Speech without a word has its answer too: Voqalize gives one for each. */
  async #finalizeEnded(turn: TurnObs): Promise<void> {
    for (const unit of turn.units) {
      if (unit.ended && !this.#isTold(turn, unit)) await this.#finalize(turn, unit, unit.text)
    }
  }

  /** Waits for the brain's next message, or for its time to be over. Whether one came. */
  #arrival(ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const done = (came: boolean): void => {
        timer.cancel()
        this.#waiting.delete(done)
        resolve(came)
      }
      const timer = this.#after(ms, () => done(false))
      this.#waiting.add(done)
    })
  }

  /**
   * Calls back after this time, when everything that had arrived by then has been read. Node fires its timers
   * before it looks at its sockets, so after a busy moment a brain that answered in time would seem silent.
   */
  #after(ms: number, then: () => void): Timer {
    return this.#clock.setTimer(() => void setImmediate(then), Math.min(ms, LONGEST_TIMER_MS))
  }

  /** Waits until the brain has sent nothing for `quietForMs`. */
  async #quiet(quietForMs: number, timeoutMs: number): Promise<void> {
    const deadline = this.#clock.now() + timeoutMs
    while (this.#clock.now() < deadline && !this.#closed) {
      this.#checkFault()
      if (!(await this.#arrival(quietForMs))) return
    }
    this.#checkFault()
  }

  // ─── Turns ─────────────────────────────────────────────────────────────────

  async #startSession({
    init, finalizeGreeting = true, greetingTimeoutMs = 3_000, quietForMs = this.quietForMs,
  }: NonNullable<Parameters<VoqalizeDriver['startSession']>[0]>): Promise<Turn | null> {
    const { sessionId } = this
    await this.#send(new SessionStartFrame({
      sessionId, turnId: BigInt(GREETING_TURN), init: init ?? {}, capabilities: new Set(this.capabilities),
    }))
    const greeted = (): boolean => this.turns.get(GREETING_TURN)?.units.some((unit) => unit.ended) === true
    const deadline = this.#clock.now() + greetingTimeoutMs
    if (!(await this.until(greeted, greetingTimeoutMs))) return null
    await this.#playOut(GREETING_TURN, deadline, quietForMs, greetingTimeoutMs)
    const turn = this.#turn(GREETING_TURN)
    if (finalizeGreeting) await this.#finalizeEnded(turn)
    return new Turn({ turnId: GREETING_TURN, units: [...turn.units], completed: turn.completed })
  }

  /**
   * Waits until the brain is done with a turn. The wire has no message for that: it is when all speech that it began
   * has ended, and it has then been quiet for a moment. Speech that it begins in that moment belongs to the turn, however
   * long its first words take: so it waits again, and not only for what had already arrived. A brain that never ends its
   * speech has until the deadline.
   */
  async #playOut(turnId: number, deadline: number, quietForMs: number, timeoutMs: number): Promise<void> {
    const over = (): boolean => this.turns.get(turnId)?.completed === true
    for (;;) {
      const ended = await this.until(over, deadline - this.#clock.now())
      await this.#quiet(quietForMs, timeoutMs)
      if (!ended || over()) return
    }
  }

  /** Opens a turn and plays the brain's answer. */
  async #answer(
    opening: Frame,
    turnId: number,
    { timeoutMs = this.defaultTimeoutMs, finalize = true, quietForMs = this.quietForMs }: {
      readonly timeoutMs?: number | undefined
      readonly finalize?: boolean | undefined
      readonly quietForMs?: number | undefined
    },
  ): Promise<Turn> {
    await this.#send(opening)
    await this.#playOut(turnId, this.#clock.now() + timeoutMs, quietForMs, timeoutMs)
    const turn = this.#turn(turnId)
    if (finalize) await this.#finalizeEnded(turn)
    return new Turn({ turnId, units: [...turn.units], completed: turn.completed })
  }

  async #bargeIn(text: string, {
    speakDelayMs = 150, waitForSpeech = true, waitForComplete = false, heardPrefix = null, interrupts = 1,
    timeoutMs = this.defaultTimeoutMs,
  }: NonNullable<Parameters<VoqalizeDriver['bargeIn']>[1]>): Promise<Turn> {
    const turnId = this.nextTurn()
    await this.#send(new UserMessageFrame({ turnId: BigInt(turnId), text }))
    const some = (is: (unit: SpeechObs) => boolean): boolean => this.turns.get(turnId)?.units.some(is) === true
    if (waitForComplete) {
      await this.until(() => some((unit) => unit.ended), timeoutMs)
      await this.#quiet(speakDelayMs > 0 ? speakDelayMs : 50, timeoutMs)
    } else if (waitForSpeech) {
      await this.until(() => some((unit) => unit.spoke), timeoutMs)
      if (speakDelayMs > 0) await this.#quiet(speakDelayMs, speakDelayMs * 2)
    } else {
      // Before any sound: after a fixed time, whatever the brain does.
      await new Promise<void>((resolve) => void this.#after(speakDelayMs, resolve))
    }

    // What is being said: the last speech that is still open, or else the last one.
    const units = this.turns.get(turnId)?.units ?? []
    const cut = units.findLast((unit) => !unit.ended) ?? units.at(-1)
    for (let i = 0; i < Math.max(1, interrupts); i++) {
      await this.#send(new InterruptionFrame({ throughTurn: BigInt(turnId) }))
    }
    // The brain does not answer an interruption. It has stopped when it is quiet.
    await this.#quiet(this.quietForMs, timeoutMs)

    const turn = this.#turn(turnId)
    const heard = cut === undefined ? null : (heardPrefix ?? cut.text)
    if (cut !== undefined) await this.#finalize(turn, cut, heard!)
    return new Turn({ turnId, units: [...turn.units], completed: turn.completed, interrupted: true, heard })
  }

  async #dumpConversation(timeoutMs?: number): Promise<Record<string, unknown>> {
    const before = this.uiCommands.length
    // This many answers before ours are for earlier questions.
    const others = this.#owed++
    const answer = (): Record<string, unknown> | undefined => this.uiCommands.slice(before).filter(isState)[others]
    await this.sendClientMessage(CONFORMANCE_DUMP_EVENT)
    await this.until(() => answer() !== undefined, timeoutMs)
    const state = answer()
    if (state === undefined) throw named('TimeoutError', `brain did not echo ${CONFORMANCE_STATE_ACTION}`)
    return (state['payload'] || {}) as Record<string, unknown>
  }
}

/** The longest time that a timer of Node takes. It fires at once for more. */
const LONGEST_TIMER_MS = 2 ** 31 - 1

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isState = ({ command }: Record<string, unknown>): boolean => command === CONFORMANCE_STATE_ACTION
