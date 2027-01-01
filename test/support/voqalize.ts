/**
 * A small Voqalize over `openCall`: it opens turns, tells the brain what was heard once a turn is
 * quiet, and honours a cancelled speech as Voqalize does. Only what `cancel-speech.test.ts` needs of
 * Python's `VoqalizeDriver`. It is apart from the kit's own, so that a fault in one does not hide one in the other.
 */
import type { Brain } from '../../src/brain.ts'
import { SpeechObs, TurnObs } from '../../src/conformance/driver.ts'
import { FinalizeFrame, UserMessageFrame, type Frame, type SpeechCancelFrame } from '../../src/wire/frames.ts'
import type { Capability } from '../../src/wire/vocabulary.ts'
import { EVERYTHING } from './session.ts'
import { openCall, rest, startFrame } from './adapter.ts'

export class FakeVoqalize {
  readonly call: ReturnType<typeof openCall>
  /** Emptied after the start, it advertised what it then does not honour. */
  readonly capabilities: Set<Capability> = new Set(EVERYTHING)
  readonly cancels: SpeechCancelFrame[] = []
  heardOnCancel: (unit: SpeechObs) => string = (unit) => unit.text
  #turns = new Map<bigint, TurnObs>()
  #unitTurn = new Map<number, TurnObs>()
  #lastTurn = 1n

  constructor(brain: Brain) {
    this.call = openCall(brain, { onFrame: (frame) => this.#see(frame) })
  }

  get log(): readonly Frame[] {
    return this.call.frames
  }

  async startSession(): Promise<TurnObs> {
    this.#turns.set(1n, new TurnObs({ turnId: 1 }))
    await this.call.receive(startFrame({ capabilities: new Set(this.capabilities) }))
    return this.#play(1n)
  }

  /** One turn, played out. `advanceMs` lets that much time go by before what was said counts as all. */
  async userSays(text: string, advanceMs = 0, language?: string): Promise<TurnObs> {
    const turnId = ++this.#lastTurn
    this.#turns.set(turnId, new TurnObs({ turnId: Number(turnId) }))
    await this.call.receive(new UserMessageFrame({ turnId, text, language }))
    if (advanceMs > 0) await this.call.advance(advanceMs)
    return this.#play(turnId)
  }

  async #play(turnId: bigint): Promise<TurnObs> {
    const turn = this.#turns.get(turnId)!
    for (const unit of turn.units) {
      if (unit.ended && !turn.finalized.has(unit.speechId)) this.#finalize(turn, unit, unit.text)
    }
    await rest()
    return turn
  }

  #finalize(turn: TurnObs, unit: SpeechObs, heardText: string): void {
    turn.finalized.add(unit.speechId)
    this.call.runner.enqueueInbound(new FinalizeFrame({ speechId: BigInt(unit.speechId), heardText }))
  }

  #see(frame: Frame): void {
    if (frame.frame === 'SpeechStartFrame') {
      const turn = this.#turns.get(frame.turnId)!
      const unit = new SpeechObs({ speechId: Number(frame.speechId), startedMs: 0 })
      turn.units.push(unit)
      this.#unitTurn.set(unit.speechId, turn)
    } else if (frame.frame === 'SpeechChunkFrame') {
      this.#unit(frame.speechId).texts.push(frame.text)
    } else if (frame.frame === 'SpeechEndFrame') {
      this.#unit(frame.speechId).ended = true
    } else if (frame.frame === 'SpeechCancelFrame') {
      this.cancels.push(frame)
      if (this.capabilities.has('speech_cancel')) this.#cut(this.#unit(frame.speechId))
    } else {
      this.other(frame)
    }
  }

  /** What a test wants to do with any other frame, such as answer a request. */
  other(_frame: Frame): void {}

  #unit(speechId: bigint): SpeechObs {
    const units = this.#unitTurn.get(Number(speechId))!.units
    return units.find((unit) => unit.speechId === Number(speechId))!
  }

  /** The cut stops the whole floor: what was said before is over, what came after was not heard. */
  #cut(cancelled: SpeechObs): void {
    const turn = this.#unitTurn.get(cancelled.speechId)!
    for (const unit of turn.units) {
      if (turn.finalized.has(unit.speechId)) continue
      const before = unit.speechId < cancelled.speechId
      if (before && !unit.ended) continue
      if (!before) unit.cancelled = unit.ended = true
      this.#finalize(turn, unit, unit.speechId > cancelled.speechId ? '' : this.heardOnCancel(unit))
    }
  }
}
