/** A brain on an OpenAI model, with tools. */
import OpenAI from 'openai'
import { z } from 'zod'
import type { Session } from '../../src/index.ts'
import { OpenAIBrain, tool, ToolChoice } from '../../src/openai/index.ts'
import { ShowSection } from './actions-and-events.ts'

const MODEL = 'a-model'
const Section = z.object({ name: z.enum(['glucose', 'meals']).describe('Section to show.') })

export class Coach extends OpenAIBrain {
  constructor() { super({ client: new OpenAI(), model: MODEL, systemInstruction: 'You are a coach.' }) }

  override get tools() { return [this.show] }

  show = tool({
    name: 'show', description: 'Put a section on screen.', input: Section,
    run: async ({ name }) => { this.session.dispatch(ShowSection({ name })); return 'shown' },
  })
}

export class CoachWhoReads extends Coach {
  readings = [5.4, 6.1]

  override get tools() { return [this.show, this.readGlucose] }

  readGlucose = tool({
    name: 'read_glucose', description: "This week's readings.", needsResultNow: true,
    run: () => this.readings,
  })

  /** Asks again when the model answered with nothing but function calls. */
  override async *respond(session: Session) {
    let spoke = false
    for await (const speech of super.respond(session)) {
      spoke ||= speech.type === 'speechStart'
      yield speech
    }
    if (!spoke) yield* this.respondWith(session, { tools: ToolChoice.NONE })
  }
}
