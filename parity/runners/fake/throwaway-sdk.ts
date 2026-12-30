/**
 * THROWAWAY. A small session in the shape of the SDK, written only to prove the runner before any
 * SDK code exists: that a session settles the same way every time, and that the scripted brain logs
 * what the cases expect. It knows nothing of tokens, keepalive or logging, and nobody should copy
 * it: `src/` is written in phase 1. Delete it when the runner tests can use the real SDK.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { toPlain, parseJson } from '../lossless.ts'
import type {
  ActionValue,
  Capability,
  Config,
  ErrorCode,
  EventDefinition,
  Finalize,
  Frame,
  RTVIMessage,
  RTVIType,
  RunSessionOptions,
  Schema,
  Sdk,
  Session,
  SessionInternals,
  SessionSocket,
  Speaking,
  Speech,
  Turn,
  TurnStep,
} from '../scripted/sdk.ts'
import type { AppEvent } from '../../../src/app-events.ts'
import type { Clock, Timer } from '../../../src/internal/clock.ts'
import { throwawayCodec as codec } from './throwaway-codec.ts'

const REQUEST_TIMEOUT_MS = 10_000
const CLOSING_LIMIT_MS = 5_000
const HIGH_WATER = 64 * 1024
const WIRE_VERSION = 3
const TO_APP: readonly RTVIType[] = ['server-message', 'server-response', 'error-response', 'ui-command', 'ui-job-group']

// ─── Errors ───────────────────────────────────────────────────────────────────

const failure = (name: string, message: string, more: object = {}): Error =>
  Object.assign(new Error(message), { name }, more)

const aborted = (why: string): Error => failure('AbortError', why)

function unsupported(op: string, capability: Capability): Error {
  const message =
    `${op}: the Voqalize serving this session does not support it (it did not advertise '${capability}'). ` +
    'Check the matching session.can_* property before calling.'
  return failure('Unsupported', message)
}

function checkConfig(c: Config): void {
  const patience = c.stt?.patience
  if (patience != null && (patience < 0 || patience > 10)) {
    throw failure(
      'ConfigError',
      `stt.patience is ${patience}, outside the range 0 to 10. It is a scale, not a duration in milliseconds or ` +
        'frames: 0 answers as soon as it can and 10 waits longest. Unset takes the deployment\'s calibration, which is 7.',
    )
  }
  const spoken = c.tts?.language != null
  if (spoken !== (c.stt?.languages ?? []).length > 0) {
    const [named, missing] = spoken ? ['tts', 'stt'] : ['stt', 'tts']
    throw failure(
      'ConfigError',
      `This configuration sets ${named}.language but not ${missing}.language. A language has two legs — the ` +
        'recognizer and the recorded speaker — and moving one without the other is silent: the words stay right and ' +
        'only the voice is wrong. Set both, even when they differ.',
    )
  }
}

// ─── Speech, brain, actions, events ───────────────────────────────────────────

class SpeechStart {
  readonly type = 'speechStart'
  speechId: number | null = null
}
class SpeechChunk {
  readonly type = 'speechChunk'
  readonly text: string
  constructor(text: string) {
    this.text = text
  }
}
class SpeechEnd {
  readonly type = 'speechEnd'
}

abstract class Brain {
  #session: Session | null = null
  get session(): Session {
    if (this.#session === null) throw new Error('the session has not started')
    return this.#session
  }
  static start(brain: Brain, session: Session): void {
    brain.#session = session
  }
  onSessionStart(_: Session): Promise<void> | void {}
  greet(_: Session): Promise<string | null | void> | string | null | void {}
  abstract onUserMessage(session: Session, msg: { text: string; language: string }, turn: Turn): Speaking
  onUserIdle(_: Session, _idle: { level: number; idleMs: number }, _turn: Turn): Speaking {}
  onRtvi(_: Session, _msg: RTVIMessage): Promise<void> | void {}
  onFinalize(_: Session, _fin: Finalize): Promise<void> | void {}
  onError(_: Session, _error: { code: ErrorCode; message: string; fatal: boolean }): Promise<void> | void {}
  onSessionEnd(_: Session): Promise<void> | void {}
}

/** The schema's output, or null when the value does not fit. */
function validate(schema: { readonly '~standard': Pick<Schema['~standard'], 'validate'> }, value: unknown): { value: unknown } | null {
  const result = schema['~standard'].validate(value)
  if (result instanceof Promise) throw new TypeError('the schema must answer at once')
  return result.issues === undefined ? { value: result.value } : null
}

class AppEvents {
  #definitions: EventDefinition[]
  constructor(...definitions: EventDefinition[]) {
    this.#definitions = definitions
  }
  parse(msg: RTVIMessage): AppEvent | null {
    if (typeof msg.data !== 'object' || msg.data === null) return null
    const data = msg.data as Record<string, unknown>
    let event: unknown, payload: unknown
    if (msg.type === 'ui-event') ({ event, payload } = data)
    else if (msg.type === 'client-message') ({ t: event, d: payload } = data)
    const definition = this.#definitions.find((d) => d.event === event)
    const fits = definition && validate(definition.schema, payload ?? {})
    return definition && fits ? { event: definition.event, payload: fits.value } : null
  }
}

// ─── The session ──────────────────────────────────────────────────────────────

/** The turn the running code belongs to. */
const currentTurn = new AsyncLocalStorage<number>()

interface RunningTurn {
  id: number
  controller: AbortController
  generator: AsyncIterator<Speech> | null
  cut: boolean
}

const isPriority = (f: Frame): boolean => ['SessionStartFrame', 'InterruptionFrame', 'CancelFrame'].includes(f.frame)
const isDroppable = (f: Frame): boolean => f.frame === 'SpeechChunkFrame' || f.frame === 'RTVIFrame'

class Lanes {
  priority: Frame[] = []
  bulk: Frame[] = []
  congested = false
  limit: number
  onDrop: () => void
  constructor(limit: number, onDrop: () => void) {
    this.limit = limit
    this.onDrop = onDrop
  }
  put(f: Frame): void {
    if (isPriority(f)) this.priority.push(f)
    else if (this.bulk.length < this.limit || !isDroppable(f)) this.bulk.push(f)
    else if (!this.congested) {
      this.congested = true
      this.onDrop()
    }
  }
  pop(): Frame | undefined {
    const f = this.priority.shift() ?? this.bulk.shift()
    if (this.priority.length + this.bulk.length <= Math.max(1, this.limit / 2)) this.congested = false
    return f
  }
}

class ThrowawaySession implements Session {
  readonly id: string
  readonly agentId = null
  readonly background = (promise: Promise<unknown>): void => void promise.catch(() => {})
  init: Record<string, unknown> = {}
  initJson = '{}'
  capabilities: ReadonlySet<Capability> = new Set()

  #socket: SessionSocket
  #clock: Clock
  #brain: Brain
  #in: Lanes
  #out: Lanes
  #arrived = Promise.withResolvers<void>()
  #closed = false
  #started = false
  #gone = Promise.withResolvers<void>()
  #done = Promise.withResolvers<void>()

  #watermark = 0
  #turns = new Set<RunningTurn>()
  #starts: (() => void)[] = []
  #hooks = new Set<Promise<unknown>>()
  #began = new Map<number, number>()

  #speechSeq = 0
  #requestSeq = 0
  #ended = false
  #open = new Set<number>()
  #cancelled = new Set<number>()
  #endWithheld = new Set<number>()
  #generated = new Map<number, string>()
  #settled = new Map<number, Finalize>()
  #answers = new Map<number, PromiseWithResolvers<Extract<Frame, { frame: 'ResponseFrame' }>>>()
  #finals = new Map<number, PromiseWithResolvers<Finalize>>()

  constructor(socket: SessionSocket, options: RunSessionOptions, clock: Clock) {
    this.id = options.sessionId
    this.#socket = socket
    this.#clock = clock
    const drop = (which: string, until: string) => () =>
      this.#hook(() =>
        this.#brain.onError(this, {
          code: 'overload',
          message: `voqalize: ${which} queue full; dropping data frames until ${until} catches up`,
          fatal: false,
        }),
      )
    this.#in = new Lanes(options.queueSize ?? 256, drop('inbound', 'consumer'))
    this.#out = new Lanes(options.queueSize ?? 256, drop('outbound', 'wire'))
    this.#brain = options.brain({ agentId: null }) as unknown as Brain
  }

  run(): Promise<void> {
    this.#socket.on('message', (data) => this.#receive(new Uint8Array(data as Buffer)))
    this.#socket.on('close', () => {
      this.#gone.resolve()
      void this.#close()
    })
    void this.#feed()
    return this.#done.promise
  }

  // ─── In and out ─────────────────────────────────────────────────────────────

  #receive(data: Uint8Array): void {
    let frame: Frame | null
    try {
      frame = codec.decodeLenient(data)
    } catch {
      return
    }
    if (frame === null || this.#closed) return
    if (frame.frame === 'ResponseFrame') {
      this.#answers.get(Number(frame.requestId))?.resolve(frame)
      return
    }
    this.#in.put(frame)
    this.#arrived.resolve()
  }

  #emit(frame: Frame): void {
    if (this.#closed) return
    this.#out.put(frame)
    queueMicrotask(this.#write)
  }

  #write = (): void => {
    while (!this.#closed && this.#socket.bufferedAmount < HIGH_WATER) {
      const frame = this.#out.pop()
      if (frame === undefined) return
      this.#socket.send(codec.encode(frame), { binary: true }, this.#write)
    }
  }

  async #feed(): Promise<void> {
    while (!this.#closed) {
      const frame = this.#in.pop()
      if (frame === undefined) {
        for (const start of this.#starts.splice(0)) start()
        await this.#arrived.promise
        this.#arrived = Promise.withResolvers()
        continue
      }
      try {
        await this.#handle(frame)
      } catch {
        // the brain's own error; the session goes on
      }
      if (frame.frame === 'EndFrame' || frame.frame === 'CancelFrame') return this.#close()
    }
  }

  #hook(call: () => unknown): Promise<unknown> {
    const running = Promise.try(call)
    this.#hooks.add(running)
    const over = (): void => void this.#hooks.delete(running)
    running.then(over, over)
    return running
  }

  async #handle(f: Frame): Promise<void> {
    if (!this.#started && !['SessionStartFrame', 'EndFrame', 'CancelFrame'].includes(f.frame)) return
    switch (f.frame) {
      case 'SessionStartFrame':
        return this.#start(f)
      case 'UserMessageFrame':
        this.#began.set(Number(f.turnId), this.#clock.now())
        return this.#turn(Number(f.turnId), (turn) => this.#brain.onUserMessage(this, { text: f.text, language: f.language }, turn))
      case 'UserIdleFrame':
        this.#began.set(Number(f.turnId), this.#clock.now())
        return this.#turn(Number(f.turnId), (turn) => this.#brain.onUserIdle(this, { level: f.level, idleMs: f.idleMs }, turn))
      case 'InterruptionFrame':
        this.#watermark = Math.max(this.#watermark, Number(f.throughTurn))
        for (const turn of this.#turns) if (turn.id <= this.#watermark) this.#cut(turn)
        return
      case 'FinalizeFrame': {
        const speechId = Number(f.speechId)
        const generated = this.#generated.get(speechId) ?? ''
        const fin = { speechId, heard: f.heardText, generated, interrupted: f.heardText !== generated }
        this.#generated.delete(speechId)
        this.#open.delete(speechId)
        this.#endWithheld.delete(speechId)
        this.#settled.set(speechId, fin)
        this.#finals.get(speechId)?.resolve(fin)
        await this.#hook(() => this.#brain.onFinalize(this, fin))
        return
      }
      case 'RTVIFrame':
        this.#starts.push(() => {
          this.#hook(() => this.#brain.onRtvi(this, { type: f.type, data: f.data, id: f.id })).catch(() => {})
        })
        return
      case 'ErrorFrame':
        await this.#hook(() => this.#brain.onError(this, { code: f.code, message: f.message, fatal: f.fatal }))
    }
  }

  async #start(f: Extract<Frame, { frame: 'SessionStartFrame' }>): Promise<void> {
    this.init = toPlain(parseJson(f.initJson)) as Record<string, unknown>
    this.initJson = f.initJson
    this.capabilities = f.capabilities
    Brain.start(this.#brain, this)
    this.#started = true
    this.#began.set(Number(f.turnId), this.#clock.now())
    const refuse = (code: ErrorCode, message: string): void => {
      this.#emit({ frame: 'ErrorFrame', code, message, fatal: true })
      this.end()
    }
    if (f.wireVersion !== WIRE_VERSION) {
      refuse('wire_version', `wire version mismatch: Voqalize speaks ${f.wireVersion}, this SDK speaks ${WIRE_VERSION}`)
      return
    }
    let opening: unknown
    let hook = 'on_session_start'
    try {
      await this.#hook(() => this.#brain.onSessionStart(this))
      hook = 'greet'
      opening = await this.#hook(() => this.#brain.greet(this))
    } catch (error) {
      refuse('internal', `${hook} failed: ${(error as Error).message}`)
      return
    }
    if (typeof opening !== 'string' || opening === '') return
    const turn = Number(f.turnId)
    if (turn <= this.#watermark) return
    const unit = this.#speak(turn, null, new SpeechStart())
    this.#speak(turn, this.#speak(turn, unit, new SpeechChunk(opening)), new SpeechEnd())
  }

  // ─── Turns ──────────────────────────────────────────────────────────────────

  #turn(id: number, begin: (turn: Turn) => Speaking): void {
    if (id <= this.#watermark) return
    const running: RunningTurn = { id, controller: new AbortController(), generator: null, cut: false }
    this.#turns.add(running)
    this.#starts.push(() => {
      if (running.cut) return
      void this.#hook(() => currentTurn.run(id, () => this.#drive(running, begin)))
        .catch(() => {})
        .finally(() => {
          this.#turns.delete(running)
          running.controller.abort(aborted('the turn is over'))
        })
    })
  }

  #cut(turn: RunningTurn): void {
    if (turn.cut) return
    turn.cut = true
    this.#turns.delete(turn)
    turn.controller.abort(aborted('the turn was cut'))
    currentTurn.run(turn.id, () => void Promise.try(() => turn.generator?.return?.()).catch(() => {}))
  }

  async #drive(turn: RunningTurn, begin: (turn: Turn) => Speaking): Promise<void> {
    const { signal } = turn.controller
    const speaking = begin({
      signal,
      race: (work) => {
        const { promise, resolve, reject } = Promise.withResolvers<never>()
        void resolve
        const onAbort = (): void => reject(signal.reason)
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
        return Promise.race([work, promise]).finally(() => signal.removeEventListener('abort', onAbort))
      },
    })
    if (speaking === undefined || !(Symbol.asyncIterator in speaking)) return speaking
    const it = speaking[Symbol.asyncIterator]()
    turn.generator = it
    let unit: number | null = null
    try {
      while (true) {
        const step = await it.next()
        if (turn.cut || step.done === true) return
        unit = this.#speak(turn.id, unit, step.value)
      }
    } catch (error) {
      await it.return?.()
      throw error
    } finally {
      if (unit !== null && !turn.cut) this.#closeUnit(unit)
    }
  }

  /** Puts one yielded object on the wire. Returns the unit that is open afterwards. */
  #speak(turnId: number, unit: number | null, event: Speech): number | null {
    const closed = unit !== null && this.#isClosed(unit)
    switch (event.type) {
      case 'speechStart': {
        if (unit !== null && !closed) throw failure('WireError', 'SpeechStart inside an open speech unit')
        const speechId = ++this.#speechSeq
        ;(event as SpeechStart).speechId = speechId
        this.#open.add(speechId)
        this.#generated.set(speechId, '')
        this.#emit({ frame: 'SpeechStartFrame', speechId: BigInt(speechId), turnId: BigInt(turnId) })
        return speechId
      }
      case 'speechChunk': {
        if (unit === null) throw failure('WireError', 'SpeechChunk outside a speech unit')
        const { text } = event as SpeechChunk
        if (text !== '' && !closed) {
          this.#generated.set(unit, this.#generated.get(unit) + text)
          this.#emit({ frame: 'SpeechChunkFrame', speechId: BigInt(unit), text })
        }
        return unit
      }
      default:
        if (unit === null) throw failure('WireError', 'SpeechEnd with no open speech unit')
        this.#closeUnit(unit)
        return null
    }
  }

  #isClosed = (unit: number): boolean => this.#cancelled.has(unit) || !this.#open.has(unit)

  #closeUnit(unit: number): void {
    if (!this.#isClosed(unit)) this.#emit({ frame: 'SpeechEndFrame', speechId: BigInt(unit) })
    else if (this.#open.has(unit)) this.#endWithheld.add(unit)
  }

  // ─── What a brain can call ──────────────────────────────────────────────────

  get canCancelSpeech(): boolean {
    return this.capabilities.has('speech_cancel')
  }
  get canConfigureStrings(): boolean {
    return this.capabilities.has('string_config')
  }
  get canReportSteps(): boolean {
    return this.capabilities.has('turn_steps')
  }
  get canRedial(): boolean {
    return this.capabilities.has('redial')
  }
  get canLate(): boolean {
    return this.capabilities.has('late')
  }

  dispatch(action: ActionValue): void {
    const { command, payload } = action
    this.sendRtvi('ui-command', { command, payload })
  }

  sendRtvi(type: RTVIType, data: unknown = null, options: { id?: string | null | undefined } = {}): void {
    if (!TO_APP.includes(type)) {
      const sendable = [...TO_APP].sort().map((t) => `'${t}'`)
      throw failure(
        'WireError',
        `a brain may not send RTVI '${type}': the app originates it. Sendable types are [${sendable.join(', ')}].`,
      )
    }
    const turn = currentTurn.getStore()
    this.#emit({ frame: 'RTVIFrame', type, data, id: options.id ?? null, turnId: turn === undefined ? null : BigInt(turn) })
  }

  end(): void {
    if (this.#ended) return
    this.#ended = true
    this.#emit({ frame: 'EndFrame' })
  }

  async configure(config: Config): Promise<void> {
    checkConfig(config)
    const named = config.tts?.voice != null || config.tts?.language != null || (config.stt?.languages ?? []).length > 0
    if (named && !this.canConfigureStrings) throw unsupported('configure', 'string_config')
    if (config.redial?.enabled === true && !this.canRedial) throw unsupported('configure', 'redial')
    if (config.late != null && !this.canLate) throw unsupported('configure', 'late')
    const requestId = ++this.#requestSeq
    const answer = Promise.withResolvers<Extract<Frame, { frame: 'ResponseFrame' }>>()
    this.#answers.set(requestId, answer)
    this.#emit({ frame: 'ConfigureFrame', requestId: BigInt(requestId), config })
    const late = failure('TimeoutError', 'configure: Voqalize did not answer within 10s, so whether it applied is unknown')
    try {
      const response = await this.#within(answer.promise, late)
      if (!response.accepted) {
        throw failure('RequestRejected', `configure rejected: ${response.detail}`, { code: response.code })
      }
    } finally {
      this.#answers.delete(requestId)
    }
  }

  async cancelSpeech(id: number | null): Promise<Finalize> {
    if (!this.canCancelSpeech) throw unsupported('cancel_speech', 'speech_cancel')
    if (id === null) throw new RangeError('cancel_speech: this SpeechStart has no speech_id yet.')
    const settled = this.#settled.get(id)
    if (settled !== undefined) return settled
    if (!this.#open.has(id)) throw new RangeError(`cancel_speech: speech ${id} was never opened by this session`)
    const final = this.#finals.getOrInsertComputed(id, () => Promise.withResolvers<Finalize>())
    if (!this.#cancelled.has(id)) {
      this.#cancelled.add(id)
      this.#emit({ frame: 'SpeechCancelFrame', speechId: BigInt(id) })
    }
    const late = failure('TimeoutError', `cancel_speech: Voqalize did not finalize speech ${id} within 10s`)
    try {
      return await this.#within(final.promise, late)
    } catch (error) {
      this.#cancelled.delete(id)
      if (this.#endWithheld.delete(id)) this.#emit({ frame: 'SpeechEndFrame', speechId: BigInt(id) })
      throw error
    }
  }

  reportStep(step: TurnStep, options: { turnId?: number | null | undefined } = {}): void {
    if (!this.canReportSteps) throw unsupported('report_step', 'turn_steps')
    const turn = options.turnId ?? currentTurn.getStore()
    if (turn === undefined) {
      throw new RangeError(
        'report_step was called outside a turn without a turn_id; pass the turn the step belongs to.',
      )
    }
    const sinceStart = Math.round(this.#clock.now() - (this.#began.get(turn) ?? 0))
    this.#emit({
      frame: 'TurnStepFrame',
      turnId: BigInt(turn),
      kind: step.kind,
      name: step.name,
      provider: step.provider ?? '',
      startMs: step.startMs ?? Math.max(0, sinceStart - step.durationMs),
      durationMs: step.durationMs,
      firstOutputMs: step.firstOutputMs ?? null,
      counts: Object.fromEntries(Object.entries(step.counts ?? {}).map(([k, n]) => [k, BigInt(n)])),
    })
  }

  /** `work`, or `late` after 10 s, or an AbortError when the session closes. */
  async #within<T>(work: Promise<T>, late: Error): Promise<T> {
    const { promise, reject } = Promise.withResolvers<never>()
    const timer: Timer = this.#clock.setTimer(() => reject(late), REQUEST_TIMEOUT_MS)
    this.#waits.add(reject)
    try {
      return await Promise.race([work, promise])
    } finally {
      this.#waits.delete(reject)
      timer.cancel()
    }
  }
  #waits = new Set<(why: Error) => void>()

  // ─── The end ────────────────────────────────────────────────────────────────

  async #close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    this.#arrived.resolve()
    for (const turn of this.#turns) this.#cut(turn)
    for (const reject of this.#waits) reject(aborted('the session ended'))
    const limit = Promise.withResolvers<void>()
    const timer = this.#clock.setTimer(limit.resolve, CLOSING_LIMIT_MS)
    await Promise.race([Promise.allSettled(this.#hooks), limit.promise])
    timer.cancel()
    try {
      if (this.#started) await this.#brain.onSessionEnd(this)
    } catch {
      // the brain's own error
    }
    await this.#gone.promise // as Python: the session returns when the socket is gone
    this.#done.resolve()
  }
}

export const throwawaySdk: Sdk = {
  source: '@voqalize/agent-sdk throwaway',
  Brain: Brain as unknown as Sdk['Brain'],
  SpeechStart,
  SpeechChunk,
  SpeechEnd,
  defineAction: (command, schema) =>
    Object.assign(
      (fields: unknown): ActionValue => {
        const fits = validate(schema, fields)
        if (fits === null) throw new TypeError(`${command}: the fields do not fit the schema`)
        return { type: 'action', command, payload: fits.value as Record<string, unknown> }
      },
      { command, schema },
    ),
  defineEvent: (event, schema) => ({ type: 'eventDefinition', event, schema }),
  AppEvents: AppEvents as unknown as Sdk['AppEvents'],
  runSession: async (socket: SessionSocket, options: RunSessionOptions, { clock }: SessionInternals) =>
    new ThrowawaySession(socket, options, clock).run(),
  codec,
}
