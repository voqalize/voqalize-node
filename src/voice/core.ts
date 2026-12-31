import { Brain } from '../brain.ts'
import { SpeechEnd, type Finalize, type Speech, type Turn, type UserMessage } from '../events.ts'
import { currentCall } from '../internal/context.ts'
import { log } from '../internal/logger.ts'
import { handled } from '../internal/promises.ts'
import { pyRepr } from '../internal/py-repr.ts'
import { isPySpace } from '../internal/py-space.ts'
import { attempt, errorMessage } from '../internal/safe-text.ts'
import { systemClock } from '../internal/system-clock.ts'
import { describe, raceAbort } from '../internal/turn.ts'
import type { Session } from '../session.ts'
import { Awaiting, type TurnSpeech } from './awaiting.ts'
import { LiveTurn, roundHalfEven, stopped, type Work } from './live-turn.ts'
import type { ModelChunk, ToolChoice } from './model.ts'
import { RETRY_TEXT } from './retry-text.ts'
import { keepState } from './state.ts'
import { TOOL_BUDGET_MS, type Tool } from './tool.ts'
import { Unit } from './unit.ts'

/** The options of `VoiceCore`. */
export interface VoiceCoreOptions {
  /** The model's name, as your provider writes it. */
  readonly model: string
  /**
   * How many times one turn may ask the model again for the result of a tool with
   * `needsResultNow`. 6 by default. The last time it may call no tool, so it has to answer.
   * A whole number, 0 or more. Any other is refused with a `RangeError`.
   */
  readonly maxToolHops?: number | undefined
  /** Whether to add each model request and tool to the record of the call. True by default. */
  readonly reportSteps?: boolean | undefined
}

/**
 * The part of a brain that is the same for every model: it speaks while the model writes, runs
 * tools, and keeps the conversation as the caller heard it. `OpenAIBrain` and `GeminiBrain` are
 * built on it.
 *
 * To connect another model, extend it and write the abstract methods. Each answers one small
 * question about your model's own types. `Message` is one entry of the conversation as your model
 * takes it, and `Request` the settings of one request.
 */
export abstract class VoiceCore<Message, Request> extends Brain {
  /** The company that bills for the model, as the record of the call names it. */
  readonly provider: string = ''

  readonly #model: string
  readonly #maxToolHops: number
  readonly #reportSteps: boolean
  /** The conversation in the model's own type, and the clock. */
  readonly #state = keepState(this, { history: [] as Message[], clock: systemClock })
  /** Units that opened speech and whose finalize has not come. */
  readonly #awaiting = new Awaiting<Message>((unit, sent) => this.#keepSent(unit, sent))

  constructor(options: VoiceCoreOptions) {
    super()
    const { model, maxToolHops = 6, reportSteps = true } = options
    // In Python any other number is never reached, and a model that keeps calling tools is asked for ever.
    if (!Number.isInteger(maxToolHops) || maxToolHops < 0) {
      throw new RangeError(`maxToolHops must be a whole number, 0 or more, not ${typeof maxToolHops === 'number' ? maxToolHops : describe(maxToolHops)}`)
    }
    this.#model = model
    this.#maxToolHops = maxToolHops
    this.#reportSteps = reportSteps
  }

  /** The model that every request names. */
  get model(): string {
    return this.#model
  }

  /**
   * What the model can do. Override it. It is read once per turn. Let each tool return only what the model needs: the
   * ready-made brains leave out parts of a result with more than 1,000,000 values or 254 levels. See `tool`.
   */
  get tools(): readonly Tool[] {
    return []
  }

  /**
   * Tells the model something without starting a turn, usually what the caller just did on screen:
   * `this.appendNote('(They set the quantity to 3.)')`. Write what happened, in one sentence, not
   * the whole state of the screen. Safe at any time, also inside a tool.
   */
  appendNote(text: string): void {
    this.#state.history.push(this.newUserTurn(text))
  }

  /**
   * Speaks a line of your own inside a turn: `yield* this.sayLine('One moment.')`. The model does
   * not learn of it unless you pass `remember: true`. Use this and not a `SpeechStart` of your own,
   * which would mix up what the caller heard of the model's words.
   */
  async *sayLine(
    line: string,
    options: { readonly remember?: boolean | undefined } = {},
  ): AsyncGenerator<Speech, void, void> {
    const { remember = false } = options
    const signal = currentCall()?.turn?.signal
    const speech = this.#awaiting.turn()
    const unit = new Unit(this.newModelTurn(remember ? [this.newTextPart(line)] : []))
    unit.isRemembered = remember
    for (const start of this.#awaiting.open(speech, unit)) {
      yield start
      if (signal?.aborted === true) throw stopped(signal)
    }
    // Its report is there already when the speech was cancelled before its words: nobody hears them (A3).
    if (remember && unit.heard !== '') this.#state.history.push(unit.content)
    yield this.#awaiting.words(speech, unit, line)
    yield new SpeechEnd()
  }

  /** Adds what the caller said to the conversation, and answers with `respond`. */
  override onUserMessage(session: Session, msg: UserMessage, _turn: Turn): AsyncGenerator<Speech, void, void> {
    // Now, and not when the generator first runs: messages stay in the order in which they came.
    this.#state.history.push(this.newUserTurn(msg.text))
    return this.respond(session)
  }

  /**
   * Has the model answer the conversation as it is. Override it to add to every turn, and call
   * `super.respond(session)` in it.
   */
  respond(session: Session): AsyncGenerator<Speech, void, void> {
    return this.#respond(session, null)
  }

  /**
   * The same with a limit on the tools: `ToolChoice.NONE` makes the model speak, and
   * `ToolChoice.only('name')` makes it call that one. It does not go through your `respond`.
   */
  respondWith(session: Session, { tools }: { readonly tools: ToolChoice }): AsyncGenerator<Speech, void, void> {
    return this.#respond(session, tools)
  }

  /**
   * Cuts the conversation to what the caller heard. If you override it, call
   * `super.onFinalize(session, fin)`.
   */
  override onFinalize(_session: Session, fin: Finalize): Promise<void> | void {
    const unit = this.#awaiting.next(fin.speechId)
    if (unit !== undefined) {
      // Of an answer that the customer's code spoke in two speeches, the second adds to the first.
      const before = unit.heard ?? ''
      const apart = before !== '' && fin.heard !== '' && !isPySpace(before.at(-1)!) && !isPySpace(fin.heard[0]!)
      unit.heard = `${before}${apart ? ' ' : ''}${fin.heard}`
      this.#rewrite(unit, unit.heard)
    }
    // The greeting: the SDK speaks what `greet` returns, so this is the only place that learns of it.
    else if (fin.heard !== '') this.#state.history.push(this.newModelTurn([this.newTextPart(fin.heard)]))
  }

  /**
   * Runs one function call and gives what the model should read: `{ result }`, or `{ error }` when
   * the tool failed or `tool` is undefined. For your `run`: hand it the `signal` that `run` got. It
   * also logs a slow or failed tool. When the caller talks over the turn it rejects instead, and
   * logs nothing, because a tool that was stopped did not fail.
   */
  protected invokeTool(
    tool: Tool | undefined,
    name: string,
    signal: AbortSignal,
    run: () => Promise<unknown>,
  ): Promise<{ result: unknown } | { error: string }> {
    return handled(this.#invoke(tool, name, signal, run))
  }

  async #invoke(
    tool: Tool | undefined,
    name: string,
    signal: AbortSignal,
    run: () => Promise<unknown>,
  ): Promise<{ result: unknown } | { error: string }> {
    const { clock } = this.#state
    const started = clock.now()
    let answer: { result: unknown } | { error: string }
    if (tool === undefined) {
      answer = { error: `there is no tool named ${pyRepr(name)}` }
      log.warning(`tool ${name} failed: ${answer.error}`)
    } else {
      if (signal.aborted) throw stopped(signal)
      try {
        answer = { result: (await raceAbort(signal, run())) ?? null }
      } catch (error) {
        if (signal.aborted) throw stopped(signal)
        answer = { error: errorMessage(error) }
        // The model may well tell the caller that it did the thing, so say here that it did not. The
        // text goes to DEBUG: it may hold what the caller said.
        log.warning(`tool ${name} failed: ${kindOf(error)}. The reason is logged at DEBUG`)
        log.debug(`tool ${name} failed: ${answer.error}`, error)
      }
      // It may have finished in the same instant as the turn was cut.
      if (signal.aborted) throw stopped(signal)
    }
    const took = clock.now() - started
    if (took > TOOL_BUDGET_MS) {
      log.warning(
        `tool ${this.constructor.name}.${name} took ${roundHalfEven(took)}ms, over the ${TOOL_BUDGET_MS}ms budget; the user waited for it`,
      )
    }
    return answer
  }

  // ─── The turn ──────────────────────────────────────────────────────────────

  /**
   * One request, and the turn ends when its stream does. Each call runs the moment it arrives, after the
   * speech before it. It asks again for the result of a tool with `needsResultNow`, and once for a call
   * that the model wrote as text.
   */
  async *#respond(session: Session, tools: ToolChoice | null): AsyncGenerator<Speech, void, void> {
    const signal = currentCall()?.turn?.signal ?? null
    const speech = this.#awaiting.turn()
    const settings = this.turnRequest(tools)
    const declared = this.requestTools(settings)
    const model = this.#model
    const turn = new LiveTurn<Message>({
      signal,
      model,
      clock: this.#state.clock,
      report: (work) => this.#report(session, work),
      tidy: (cut) => this.#tidy(cut),
    })
    let retried = false
    let note = false
    let followups = 0
    // Nothing in a `finally` here may yield or wait: an interruption closes the generator there. And no
    // `yield*`: it waits at its end, also when it had nothing to yield, and a cut may come in between.
    try {
      while (true) {
        // A copy: a finalize may edit the conversation while the model reads it.
        const contents = [...this.#state.history]
        // On this request only, and never in the conversation.
        if (note) contents.push(this.retryNoteTurn())
        note = false
        let request = settings
        const isLast = followups === this.#maxToolHops
        if (isLast) {
          log.warning(`turn: model=${model} reached max_tool_hops=${this.#maxToolHops}; the last request may not call a tool`)
          request = this.answerNowRequest(settings)
        }
        // It called a tool whose result the model needs now.
        let awaited = false
        // It tried to call a tool, nothing ran, and it made no real call after it.
        let stranded = false
        const asked = turn.ask((stop) => this.modelStream(contents, request, stop))
        try {
          while (true) {
            const chunk = await asked.next()
            turn.check()
            if (chunk === null) break
            let speak: string[] = []
            for (const part of chunk.parts) {
              const unit = (turn.unit ??= this.#openUnit())
              if (part.kind !== 'call') {
                this.#extend(unit, part.raw)
                if (part.kind === 'text') speak.push(...unit.release(part.text))
                continue
              }
              for (const each of this.#speak(turn, speech, unit, speak)) yield each
              speak = []
              this.#extend(unit, part.raw)
              unit.called = true
              turn.running = { unit, part: part.raw }
              const name = this.callName(part.call)
              const tool = declared.get(name)
              const started = turn.now
              const result = await raceAbort(turn.signal, this.run(tool, part.call, turn.signal))
              turn.check()
              if (!this.#file(unit, result)) {
                // A finalize took the unit out, because the caller heard nothing of it. Python fails here
                // (issue 312). What comes out is the same: no result, no step, and no other request.
                log.warning(`turn: model=${model} called ${name} after its answer had left the conversation; the turn ends`)
                return
              }
              this.#report(session, { kind: 'tool', name, started })
              turn.running = null
              turn.calls++
              if (tool?.needsResultNow === true) {
                turn.awaited++
                awaited = true
              }
            }
            const { unit } = turn
            const { finished, malformed } = chunk
            if (unit !== null) {
              if (finished) speak.push(...unit.settle({ malformed }))
              for (const each of this.#speak(turn, speech, unit, speak)) yield each
              if (unit.leaked === true && unit.speaking) {
                log.warning(
                  `turn: model=${model} wrote a function call as text after speech began; the words before it were spoken and none of the call was`,
                )
                for (const each of this.#stopSpeaking(turn, unit)) yield each
              }
            }
            if (!finished) continue
            if (unit !== null) {
              for (const each of this.#stopSpeaking(turn, unit)) yield each
              stranded = this.#close(unit) || stranded
            } else if (malformed) {
              // A malformed call usually comes with no part at all.
              stranded = true
            }
            turn.unit = null
          }
        } finally {
          asked.end()
        }
        if (turn.unit !== null) {
          // The stream ended without saying that it had finished.
          const { unit } = turn
          for (const each of this.#speak(turn, speech, unit, unit.settle({ malformed: false }))) yield each
          for (const each of this.#stopSpeaking(turn, unit)) yield each
          stranded = this.#close(unit) || stranded
          turn.unit = null
        }
        if (stranded && !retried) {
          log.warning(
            `turn: model=${model} wrote a function call as text or malformed; none of the call was spoken and nothing ran — asking once more`,
          )
          retried = note = true
          continue
        }
        if (stranded) {
          log.warning(`turn: model=${model} wrote a function call as text or malformed again; the turn ends without it`)
          return
        }
        if (!awaited || isLast) return
        followups++
      }
    } finally {
      turn.end()
    }
  }

  /** Text as speech; the first of a unit opens it. */
  *#speak(
    turn: LiveTurn<Message>,
    speech: TurnSpeech<Message>,
    unit: Unit<Message>,
    pieces: readonly string[],
  ): Generator<Speech, void, void> {
    if (pieces.length === 0) return
    turn.markSpeak()
    if (!unit.speaking) {
      for (const start of this.#awaiting.open(speech, unit)) {
        yield start
        turn.check()
      }
      unit.speaking = true
    }
    for (const piece of pieces) {
      yield this.#awaiting.words(speech, unit, piece)
      turn.check()
    }
  }

  *#stopSpeaking(turn: LiveTurn<Message>, unit: Unit<Message>): Generator<Speech, void, void> {
    if (!unit.speaking) return
    yield new SpeechEnd()
    turn.check()
    unit.speaking = false
  }

  /** What is left when a turn ends, in any way. After a normal end there is nothing. */
  #tidy({ running, unit }: LiveTurn<Message>): void {
    // A call without a result: no model takes that with the next request.
    if (running !== null) this.#keepParts(running.unit, (part) => part !== running.part)
    // Cut while an opening was held, or while a call written as text still came: nobody heard it.
    if (unit !== null && unit.leaked !== false) this.#strip(unit)
  }

  #report(session: Session, { kind, name, started, first = null, counts = {} }: Work): void {
    if (!this.#reportSteps || !session.canReportSteps) return
    const now = this.#state.clock.now()
    try {
      session.reportStep({
        kind,
        name,
        provider: kind === 'model' ? this.provider : '',
        durationMs: roundHalfEven(now - started),
        firstOutputMs: first === null ? null : roundHalfEven(first - started),
        counts,
      })
    } catch (error) {
      log.error(`turn: model=${this.#model} could not report a ${kind} step`, error)
    }
  }

  // ─── The conversation ──────────────────────────────────────────────────────

  /** In the conversation from now on, so that a cut leaves behind what was written until then. */
  #openUnit(): Unit<Message> {
    const unit = new Unit(this.newModelTurn([]))
    this.#state.history.push(unit.content)
    return unit
  }

  /**
   * Adds what the model wrote. Voqalize sends one finalize for each unit. One that comes while the unit is
   * still written follows a `cancelSpeech` and closes the unit: nothing after it is spoken, and no second
   * finalize says so. So later words stay out, in this turn's next request too, just as when the finalize
   * comes at the end. Python keeps them as if they were heard (approved difference A3). Thoughts and calls
   * are no speech, and stay.
   */
  #extend({ content, heard }: Unit<Message>, part: unknown): void {
    if (heard !== null && this.#isSpeech(part)) return
    this.setTurnParts(content, [...this.turnParts(content), part])
  }

  /**
   * Puts the result of a call right after the message that made it, whatever was added meanwhile. False when
   * that message is no longer there.
   */
  #file(unit: Unit<Message>, result: unknown): boolean {
    const { history } = this.#state
    if (unit.responses === null) {
      const at = history.indexOf(unit.content)
      if (at === -1) return false
      unit.responses = this.newResultsTurn()
      history.splice(at + 1, 0, unit.responses)
    }
    this.setTurnParts(unit.responses, [...this.turnParts(unit.responses), result])
    return true
  }

  /** Ends a unit. True when the turn still waits for a call that never ran. */
  #close(unit: Unit<Message>): boolean {
    // The model would read its own call written as text, and write the next one like it.
    if (unit.leaked === true) this.#strip(unit)
    return unit.failedCall
  }

  /** Takes out a call written as text and keeps what was said before it. */
  #strip(unit: Unit<Message>): void {
    if (unit.said.length > 0) this.#rewrite(unit, unit.heard ?? unit.said.join(''))
    else this.#unsay(unit)
  }

  /** The turn is over, and only `sent` of this unit's words went out. */
  #keepSent(unit: Unit<Message>, sent: string): void {
    unit.heard = sent
    if (sent === '') return this.#unsay(unit)
    const written = this.turnParts(unit.content).filter((part) => this.#isSpeech(part))
    if (written.map((part) => this.partText(part)).join('') !== sent) this.#rewrite(unit, sent)
  }

  /** Nobody heard this unit. Its real calls ran and have their results: those stay. */
  #unsay(unit: Unit<Message>): void {
    this.#keepParts(unit, (part) => this.partIsCall(part))
  }

  /** Whether it has words that the caller may hear. Reasoning has words too, but nobody hears those. */
  #isSpeech(part: unknown): boolean {
    return this.partText(part) !== '' && !this.partIsThought(part)
  }

  /**
   * Makes `words` all that the model said in this unit: they take the place of its first words, and the
   * later words go. Reasoning stays as it is (issue 311).
   */
  #rewrite(unit: Unit<Message>, words: string): void {
    let placed = words === ''
    this.#keepParts(unit, (part) => {
      if (!this.#isSpeech(part)) return true
      if (placed) return false
      this.setPartText(part, words)
      return (placed = true)
    })
  }

  /** A message without parts is none, and leaves the conversation. */
  #keepParts({ content }: Unit<Message>, keep: (part: unknown) => boolean): void {
    const kept = this.turnParts(content).filter(keep)
    this.setTurnParts(content, kept)
    if (kept.length > 0) return
    const { history } = this.#state
    const at = history.indexOf(content)
    if (at !== -1) history.splice(at, 1)
  }

  // ─── What a connection to another model writes ────────────────────────────

  /** A message from the caller with this text. */
  protected abstract newUserTurn(text: string): Message

  /** A message from the model with these parts. */
  protected abstract newModelTurn(parts: unknown[]): Message

  /** An empty message to hold the results of tools. */
  protected abstract newResultsTurn(): Message

  /**
   * The note for the model when it wrote a function call as text. It goes with the one new attempt
   * and never into the conversation. By default, `RETRY_TEXT` as the caller's message.
   */
  protected retryNoteTurn(): Message {
    return this.newUserTurn(RETRY_TEXT)
  }

  /** The parts of a message, in order, as a new array. */
  protected abstract turnParts(turn: Message): unknown[]

  /** Replaces the parts of a message, in place. */
  protected abstract setTurnParts(turn: Message, parts: unknown[]): void

  /** A part with these words. */
  protected abstract newTextPart(text: string): unknown

  /** The words of a part, or `''` when it has none. */
  protected abstract partText(part: unknown): string

  /** Replaces the words of a text part, in place. */
  protected abstract setPartText(part: unknown, text: string): void

  /** Whether a part is the model's reasoning, which is never spoken. */
  protected abstract partIsThought(part: unknown): boolean

  /** Whether a part is a function call. */
  protected abstract partIsCall(part: unknown): boolean

  /**
   * The settings of this turn's requests: your instructions and `this.tools`, limited by `tools`
   * unless that is null. Called once per turn, so read `this.tools` here.
   */
  protected abstract turnRequest(tools: ToolChoice | null): Request

  /** The same settings, with every tool still declared and none that may be called. */
  protected abstract answerNowRequest(request: Request): Request

  /** The tools that these settings declare, by the name the model calls. */
  protected abstract requestTools(request: Request): ReadonlyMap<string, Tool>

  /** The name of the tool that a function call asks for. */
  protected abstract callName(call: unknown): string

  /**
   * Runs one function call with `invokeTool` and gives the part to send back. `tool` is undefined
   * when no tool has that name. Pass `signal` on to `tool.call`. Put a copy of the result in the part, or
   * its text: the tool may change its own object later, and the conversation must not change with it.
   */
  protected abstract run(tool: Tool | undefined, call: unknown, signal: AbortSignal): Promise<unknown>

  /**
   * One request to the model, as it writes. Pass `signal` to your model's library: it aborts when
   * the caller talks over the turn, and when nobody reads the stream any more.
   */
  protected abstract modelStream(
    contents: readonly Message[],
    request: Request,
    signal: AbortSignal,
  ): AsyncIterable<ModelChunk>
}

/** What sort of error it is, for a line that may not show its text. */
const kindOf = (error: unknown): string => attempt(() => (error instanceof Error ? error.name : typeof error), 'unknown error')
