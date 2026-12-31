/** Calls the brain for what arrives, and puts on the wire what it yields. One per session. */
import type { Brain } from '../brain.ts'
import { WireError } from '../errors.ts'
import { Finalize, type Speaking, type Speech, type Turn } from '../events.ts'
import {
  ErrorFrame,
  SpeechChunkFrame,
  SpeechEndFrame,
  SpeechStartFrame,
  WIRE_VERSION,
  type Frame,
  type ResponseFrame,
  type RTVIFrame,
  type SessionStartFrame,
} from '../wire/frames.ts'
import { ErrorCode } from '../wire/vocabulary.ts'
import { bindSession } from './brain-session.ts'
import type { Clock } from './clock.ts'
import { runInCall, type CallContext, type SentSpeech } from './context.ts'
import { log } from './logger.ts'
import { warnDroppedEvent, type Emitter, type SessionAdapter } from './runner.ts'
import { errorMessage } from './safe-text.ts'
import { SessionCore } from './session-core.ts'
import { SurrogateHold } from './text.ts'
import { abortError, describe, TurnRun } from './turn.ts'

/** How long closing waits for callbacks that still run, before it logs them and goes on. */
export const CLOSE_TIMEOUT_MS = 5_000
/** How long after a cut a turn may still run before a warning says that it ignores its signal. */
export const STUCK_TURN_MS = 2_000

export class BrainAdapter implements SessionAdapter {
  readonly #brain: Brain
  readonly #emitter: Emitter
  readonly #context: CallContext
  readonly #clock: Clock
  #session: SessionCore | null = null
  /** The connection is gone. */
  #unreachable = false
  /** Turns that an interruption can still cut, with the promise of the end of those that started. */
  #turns = new Map<TurnRun, Promise<void> | null>()
  /** The last turn that is over because the caller interrupted. */
  #watermark = 0
  /** Turns, the greeting and app messages that wait for the feeder to rest. See `#startSoon`. */
  #starts = new Set<{ readonly name: string; readonly start: () => void; readonly event: string | null }>()
  /** Callbacks that run now, by the name to log when one is stuck. */
  #running = new Map<Promise<unknown>, string>()
  /** What went on the wire for each speech whose Finalize has not come. */
  #generated = new Map<number, string>()
  /** The turn of each speech whose chunks may still wait in our queue. */
  #turnOf = new Map<bigint, number>()
  /** Those of `#turnOf` whose Finalize came. See `#forgetBefore`. */
  #finalized = new Set<bigint>()
  #closing: Promise<void> | null = null

  constructor(options: {
    readonly brain: Brain
    readonly emitter: Emitter
    readonly context: CallContext
    readonly clock: Clock
  }) {
    this.#brain = options.brain
    this.#emitter = options.emitter
    this.#context = options.context
    this.#clock = options.clock
  }

  async handleFrame(frame: Frame): Promise<void> {
    if (this.#closing !== null) return
    if (frame.frame === 'SessionStartFrame') return this.#start(frame)
    const session = this.#session
    if (session === null) return

    switch (frame.frame) {
      case 'UserMessageFrame': {
        const msg = { text: frame.text, language: frame.language }
        this.#beginTurn(session, frame.turnId, (turn) => this.#brain.onUserMessage(session, msg, turn))
        return
      }
      case 'UserIdleFrame': {
        const idle = { level: frame.level, idleMs: frame.idleMs }
        this.#beginTurn(session, frame.turnId, (turn) => this.#brain.onUserIdle(session, idle, turn))
        return
      }
      case 'InterruptionFrame':
        this.#interrupt(Number(frame.throughTurn))
        return
      case 'FinalizeFrame': {
        const speechId = Number(frame.speechId)
        const generated = this.#generated.get(speechId) ?? ''
        this.#generated.delete(speechId)
        this.#forgetBefore(frame.speechId)
        const fin = new Finalize({ speechId, heard: frame.heardText, generated })
        session.settleUnit(fin)
        await this.#hook('onFinalize', () => this.#brain.onFinalize(session, fin))
        return
      }
      case 'RTVIFrame':
        this.#startSoon('an app message', () => this.#deliverRtvi(session, frame), frame.type)
        return
      case 'ErrorFrame': {
        const error = { code: frame.code, message: frame.message, fatal: frame.fatal }
        await this.#hook('onError', () => this.#brain.onError(session, error))
        return
      }
      // The runner acts on `EndFrame` and `CancelFrame`. The rest is not for a brain.
    }
  }

  settleResponse(frame: ResponseFrame): void {
    this.#session?.settleResponse(frame)
  }

  disconnected(): void {
    this.#unreachable = true
    this.#session?.disconnected()
  }

  close(): Promise<void> {
    if (this.#closing === null) {
      const { promise, resolve } = Promise.withResolvers<void>()
      this.#closing = promise // before the brain is told anything: it may lead back here
      void this.#close().then(resolve)
    }
    return this.#closing
  }

  // ─── Session start, then the opening line ─────────────────────────────────

  async #start(frame: SessionStartFrame): Promise<void> {
    const session = new SessionCore({
      start: frame, agentId: this.#context.agentId, emitter: this.#emitter, clock: this.#clock,
    })
    // A second start: answers go to the new session from here on.
    this.#session?.disconnected()
    this.#session = session
    if (this.#unreachable) session.disconnected()
    bindSession(this.#brain, session)
    const turnId = Number(frame.turnId)
    session.beganTurn(turnId)
    if (frame.wireVersion !== WIRE_VERSION) {
      const speaks = `Voqalize speaks ${frame.wireVersion}, this SDK speaks ${WIRE_VERSION}`
      log.error(`brain: refusing the session: ${speaks}`)
      this.#fail(session, ErrorCode.WIRE_VERSION, `wire version mismatch: ${speaks}`, 'wire_version_mismatch')
      return
    }

    // The names of the hooks are Python's: they go on the wire.
    let hook = 'on_session_start'
    let opening: unknown
    try {
      await this.#hook('onSessionStart', () => this.#brain.onSessionStart(session))
      if (this.#closing !== null) return
      hook = 'greet'
      opening = await this.#hook('greet', () => this.#brain.greet(session))
    } catch (error) {
      if (this.#closing !== null) {
        log.debug(`brain: ${hook} ended with the session`, error)
        return
      }
      log.error(`brain: ${hook} failed`, error)
      this.#fail(session, ErrorCode.INTERNAL, `${hook} failed: ${errorMessage(error).toWellFormed()}`, `${hook}_failed`)
      return
    }
    if (opening && !isEmpty(opening)) this.#greetSoon(session, turnId, opening)
  }

  /** A turn like any other, which an interruption can cut. No generator: it leaves in one burst. */
  #greetSoon(session: SessionCore, turnId: number, text: unknown): void {
    this.#startSoon('the greeting', () => {
      if (turnId <= this.#watermark) return
      const mouth = this.#mouth(session, turnId)
      mouth.start({ speechId: null })
      try {
        mouth.chunk(text)
      } catch (error) {
        log.error('brain: the greeting is not text, and was not spoken', error)
      }
      mouth.end()
    })
  }

  /** Ends a call that cannot begin, rather than run it broken. */
  #fail(session: SessionCore, code: ErrorCode, message: string, reason: string): void {
    this.#emitter.send(new ErrorFrame({ code, message, fatal: true }))
    session.end(reason)
  }

  // ─── Turns ────────────────────────────────────────────────────────────────

  #beginTurn(session: SessionCore, id: bigint, speak: (turn: Turn) => Speaking): void {
    const turnId = Number(id)
    // Where the times of its steps count from: the arrival, not the first `next()`.
    session.beganTurn(turnId)
    if (turnId <= this.#watermark) return
    const mouth = this.#mouth(session, turnId)
    const run = new TurnRun({
      turnId,
      context: { ...this.#context, sent: mouth.sent },
      speak,
      onSpeech: (speech) => mouth.say(speech),
      onSettled: (how, error) => {
        if (how === 'cut') return // Voqalize closes what was open
        mouth.close()
        if (how === 'failed') log.error(`brain: turn ${turnId} failed`, error)
      },
    })
    this.#turns.set(run, null)
    this.#startSoon(`turn ${turnId}`, () => {
      if (!this.#turns.has(run)) return // cut before it began: the brain is never asked
      const finished = run.start()
      // A cut in that first step has taken it out already.
      if (this.#turns.has(run)) this.#turns.set(run, finished)
      this.#track(`turn ${turnId}`, finished.then(() => void this.#turns.delete(run)))
    })
  }

  #mouth(session: SessionCore, turnId: number): Mouth {
    return new Mouth(turnId, session, this.#emitter, this.#generated, this.#turnOf)
  }

  /** Every turn through `throughTurn` is over. Nothing goes back: Voqalize knows. */
  #interrupt(throughTurn: number): void {
    this.#watermark = Math.max(this.#watermark, throughTurn)
    for (const [run, finished] of this.#turns) {
      if (run.turnId > this.#watermark) continue
      this.#turns.delete(run)
      run.cut()
      if (finished !== null) this.#warnWhenStuck(run.turnId, finished)
    }
    // Their words that still wait here would be spoken for nothing. They stay in `#generated`: the
    // caller cut the speech off, and `interrupted` says so.
    const over = new Set<bigint>()
    for (const [speechId, turnId] of this.#turnOf) {
      if (turnId > this.#watermark) continue
      over.add(speechId)
      this.#turnOf.delete(speechId)
      this.#finalized.delete(speechId)
    }
    if (over.size > 0) this.#emitter.removeChunks(over)
  }

  /**
   * A Finalize came, so Voqalize has the start of that speech, and what was queued before it has left.
   * Its own chunks may still wait: a cancel overtakes them, and its Finalize may be back before they
   * leave. So a speech is forgotten when a later one is finalized, and one entry stays, not one for
   * each speech of the call.
   */
  #forgetBefore(speechId: bigint): void {
    if (!this.#turnOf.has(speechId)) return
    for (const past of this.#finalized) {
      if (past > speechId) continue
      this.#finalized.delete(past)
      this.#turnOf.delete(past)
    }
    this.#finalized.add(speechId)
  }

  #warnWhenStuck(turnId: number, finished: Promise<void>): void {
    const timer = this.#clock.setTimer(() => {
      log.warning(
        `brain: turn ${turnId} still runs ${STUCK_TURN_MS / 1000} s after the caller interrupted it. ` +
          'Pass turn.signal to what it waits for, or wrap the wait in turn.race().',
      )
    }, STUCK_TURN_MS)
    void finished.then(() => timer.cancel())
  }

  // ─── The app ──────────────────────────────────────────────────────────────

  async #deliverRtvi(session: SessionCore, frame: RTVIFrame): Promise<void> {
    const msg = { type: frame.type, data: frame.data, id: frame.id }
    try {
      await this.#hook('onRtvi', () => this.#brain.onRtvi(session, msg))
    } catch (error) {
      if (this.#closing !== null) log.debug('brain: onRtvi ended with the session', error)
      else log.error(`brain: onRtvi failed for '${msg.type}'`, error)
    }
  }

  // ─── Calling the brain ────────────────────────────────────────────────────

  /**
   * Starts work once the frames that arrived together have been looked at. They are handled in one
   * round of the event loop, so an `EndFrame` or an interruption right behind a message still comes
   * in time to stop it, and a feeder that waits inside `onFinalize` holds nothing up. In Python a
   * new task waits in the same way until the feeder rests.
   *
   * Each in a `setImmediate` of its own: Node empties the queue of promises between two of them. So of
   * two turns that start together, the first says all it can without waiting before the second begins.
   *
   * `event` is the type of an app's message: one that the end of the call drops is worth a warning.
   */
  #startSoon(name: string, start: () => void, event: string | null = null): void {
    const waiting = { name, start, event }
    this.#starts.add(waiting)
    setImmediate(() => {
      if (!this.#starts.delete(waiting)) return
      try {
        start()
      } catch (error) {
        log.error(`brain: ${name} could not be started`, error)
      }
    })
  }

  /** Runs a callback that cannot speak, in the context of the call. */
  #hook<T>(name: string, call: () => Promise<T> | T): Promise<T> {
    const running = runInCall(this.#context, async () => {
      const result = call()
      if (isGenerator(result)) {
        throw new WireError(
          `${name} must not be a generator: only onUserMessage and onUserIdle can speak. Use session.dispatch(...) ` +
            'to render, session.sendRtvi(...) to answer and session.end() to hang up.',
        )
      }
      return await result
    })
    this.#track(name, running)
    return running
  }

  #track(name: string, running: Promise<unknown>): void {
    this.#running.set(running, name)
    const over = (): void => void this.#running.delete(running)
    running.then(over, over)
  }

  // ─── The end ──────────────────────────────────────────────────────────────

  async #close(): Promise<void> {
    for (const { name, event } of this.#starts) {
      if (event !== null) warnDroppedEvent(event)
      else log.debug(`brain: ${name} was not started: the session closes`)
    }
    this.#starts.clear()
    const turns = [...this.#turns.keys()]
    this.#turns.clear()
    for (const run of turns) run.cut()
    this.#context.over?.abort(abortError('the call is over'))
    // A hook has no signal. What it can learn is that its request will not be answered.
    this.#session?.discardPending()
    await this.#within(Promise.allSettled(this.#running.keys()), () => {
      const stuck = [...this.#running.values()].join(', ')
      log.warning(`brain: the session closes while this still runs: ${stuck}`)
    })
    const session = this.#session
    if (session === null) return
    const ending = this.#hook('onSessionEnd', () => this.#brain.onSessionEnd(session)).catch((error: unknown) => {
      log.error('brain: onSessionEnd failed', error)
    })
    await this.#within(ending, () => log.warning(`brain: onSessionEnd still runs after ${CLOSE_TIMEOUT_MS / 1000} s; not waiting`))
    // A brain that somebody keeps leads here.
    this.#generated.clear()
    this.#turnOf.clear()
    this.#finalized.clear()
  }

  /** Waits for `work`, which never rejects, but not longer than closing may take. */
  async #within(work: Promise<unknown>, onTimeout: () => void): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>()
    const timer = this.#clock.setTimer(() => {
      onTimeout()
      resolve()
    }, CLOSE_TIMEOUT_MS)
    await Promise.race([work, promise])
    timer.cancel()
  }
}

/** Puts the speech of one turn on the wire, and holds it to the rules: a start, chunks, an end. */
class Mouth {
  readonly #turnId: number
  readonly #session: SessionCore
  readonly #emitter: Emitter
  readonly #generated: Map<number, string>
  readonly #turnOf: Map<bigint, number>
  readonly sent: SentSpeech = { starts: [], words: [] }
  /** The speech that is open: started, and not ended by the brain. */
  #open: { readonly id: number; readonly hold: SurrogateHold } | null = null

  constructor(
    turnId: number,
    session: SessionCore,
    emitter: Emitter,
    generated: Map<number, string>,
    turnOf: Map<bigint, number>,
  ) {
    this.#turnId = turnId
    this.#session = session
    this.#emitter = emitter
    this.#generated = generated
    this.#turnOf = turnOf
  }

  /** One yielded value. By its `type` and not its class: it may come from another copy of this package. */
  say(speech: Speech): void {
    const type: unknown = (speech as { type?: unknown } | null | undefined)?.type
    if (type === 'speechStart') this.start(speech as { speechId: number | null })
    else if (type === 'speechChunk') {
      if (this.chunk((speech as { text: unknown }).text)) this.sent.words.push({ chunk: speech, speechId: this.#open!.id })
    } else if (type === 'speechEnd') this.end()
    else throw new WireError(`a brain may not yield ${describe(speech)}`)
  }

  start(speech: { speechId: number | null }): void {
    if (this.#open !== null && !this.#session.isClosed(this.#open.id)) {
      throw new WireError('SpeechStart inside an open speech unit')
    }
    const id = this.#session.nextSpeechId()
    speech.speechId = id
    this.sent.starts.push(id)
    this.#open = { id, hold: new SurrogateHold() }
    this.#generated.set(id, '')
    this.#turnOf.set(BigInt(id), this.#turnId)
    this.#emitter.send(new SpeechStartFrame({ speechId: BigInt(id), turnId: BigInt(this.#turnId) }))
  }

  /** True when words went out. */
  chunk(text: unknown): boolean {
    if (this.#open === null) throw new WireError('SpeechChunk outside a speech unit')
    if (!text || this.#session.isClosed(this.#open.id)) return false
    if (typeof text !== 'string') throw new TypeError(`the text of a SpeechChunk must be a string, not ${describe(text)}`)
    const ready = this.#open.hold.push(text)
    // Half an emoji goes with the next chunk.
    return ready === '' || this.#send(this.#open.id, ready)
  }

  end(): void {
    if (this.#open === null) throw new WireError('SpeechEnd with no open speech unit')
    this.close()
  }

  /** Ends the speech that is open, if any: the brain asked, or its turn is over. */
  close(): void {
    if (this.#open === null) return
    const { id, hold } = this.#open
    this.#open = null
    if (this.#session.isClosed(id)) {
      this.#session.withholdEnd(id)
      return
    }
    this.#send(id, hold.flush())
    this.#emitter.send(new SpeechEndFrame({ speechId: BigInt(id) }))
  }

  /** Counts as generated only what is on its way: a full queue drops it (Python issue 307). */
  #send(id: number, text: string): boolean {
    if (text === '' || !this.#emitter.send(new SpeechChunkFrame({ speechId: BigInt(id), text }))) return false
    this.#generated.set(id, (this.#generated.get(id) ?? '') + text)
    return true
  }
}

/** What `yield` makes of a function. Its body would never run, without a word. */
function isGenerator(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || typeof (value as { next?: unknown }).next !== 'function') return false
  return Symbol.asyncIterator in value || Symbol.iterator in value
}

/** What is empty in Python, and not in JavaScript: a greeting of `[]` or `{}` is none. */
function isEmpty(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  return Array.isArray(value) ? value.length === 0 : Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).length === 0
}
