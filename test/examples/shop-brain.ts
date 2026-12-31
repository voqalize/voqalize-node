/** A brain on a Gemini model that shows things on screen while it talks. */
import { GoogleGenAI } from '@google/genai'
import { GeminiBrain } from '../../src/gemini/index.ts'
import type { RTVIMessage, Session } from '../../src/index.ts'
import { Mirror, Stage, StagePageEvents, type StageSpec } from '../../src/stage/index.ts'

declare const SPEC: StageSpec

export class ShopBrain extends GeminiBrain {
  stage = new Stage({ dispatch: a => this.session.dispatch(a), moves: SPEC.moveSet(), mirror: new Mirror(SPEC) })

  constructor() { super({ client: new GoogleGenAI({ apiVersion: 'v1beta' }), systemInstruction: 'You run a shop.' }) }

  override respond(session: Session) { return this.stage.cued(super.respond(session)) }

  override onRtvi(_session: Session, msg: RTVIMessage) {
    const got = this.stage.handle(StagePageEvents.parse(msg))
    if (got?.type === 'folded' && got.note !== null) this.appendNote(got.note)
    if (got?.type === 'stageResult' && got.outcome === 'failed') {
      this.appendNote(`(${got.move} did not happen: ${got.detail ?? got.outcome})`)
    }
  }

  override onSessionStart(session: Session) {
    session.background(this.stage.watch((result) => this.appendNote(`(No answer about ${result.move}.)`)))
  }

  order(room: string) {
    const callRef: string = this.stage.send('shop.order', { room }, { queue: false })
    return this.stage.shown(callRef)
  }
}
