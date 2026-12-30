/** What the compiler must refuse. Without an error on the next line, `@ts-expect-error` is one itself. */
import { createServer } from 'node:http'
import type { WebSocket } from 'ws'
import { z } from 'zod'
import {
  AppEvents,
  attach,
  Brain,
  defineAction,
  defineEvent,
  runSession,
  serve,
  SpeechChunk,
  SpeechStart,
  type RTVIMessage,
  type Session,
} from '../../src/index.ts'
import { BrainServer } from '../../src/conformance/index.ts'
import { OpenAIBrain, tool } from '../../src/openai/index.ts'
import { Stage } from '../../src/stage/index.ts'
import { VoiceCore } from '../../src/voice/index.ts'
import { Concierge } from './concierge.ts'

declare const socket: WebSocket
declare const session: Session
declare const msg: RTVIMessage
const brain = () => new Concierge()

// @ts-expect-error a brain must answer: onUserMessage is missing
export class NoAnswer extends Brain {}

// @ts-expect-error a brain that greets still has no onUserMessage
export class OnlyGreets extends Brain { override greet() { return 'Hi' } }

export class Misspelled extends Concierge {
  // @ts-expect-error no such callback
  override onUserMesage() {}
}

export class SpeaksText extends Brain {
  // @ts-expect-error speech is a SpeechChunk, not a string
  override async *onUserMessage() { yield 'hello' }
}

export class AsksScreen extends Concierge {
  // @ts-expect-error onRtvi cannot speak
  override async *onRtvi() { yield new SpeechStart() }
}

export async function hosting() {
  // @ts-expect-error a token is checked, so the agent must be named
  await runSession(socket, { brain, sessionId: 's', token: 't' })
  // @ts-expect-error saying that it is checked does not name the agent
  await runSession(socket, { brain, sessionId: 's', allowUnverified: false })
  // @ts-expect-error undefined is not an agent
  await runSession(socket, { brain, sessionId: 's', expectAgent: undefined })
  // @ts-expect-error a brain is made for each call
  await runSession(socket, { brain: new Concierge(), sessionId: 's', expectAgent: 'a' })
  // @ts-expect-error the call's id is missing
  await runSession(socket, { brain, expectAgent: 'a' })
  // @ts-expect-error a token is checked, so the agent must be named
  attach(createServer(), { path: '/brain', brain })
  // @ts-expect-error the version is missing
  await serve(brain, { apiKey: 'k', cortexUrl: 'wss://example.com' })
  // @ts-expect-error a token is checked, so the agent must be named
  new BrainServer(brain, { publicKeys: 'pem' })
}

const Show = defineAction('show', z.object({ row: z.string(), note: z.string().nullable().default(null) }))
const Set = defineEvent('set', z.object({ quantity: z.int() }))
const EVENTS = new AppEvents(Set)

export function screen() {
  session.dispatch(Show({ row: 'a' }))
  // @ts-expect-error a field is missing
  Show({})
  // @ts-expect-error a field of another type
  Show({ row: 1 })
  // @ts-expect-error the definition is not an action: call it
  session.dispatch(Show)
  // @ts-expect-error a plain object has no Standard Schema
  defineAction('show', { row: 'string' })

  const event = EVENTS.parse(msg)
  // @ts-expect-error it may be null
  event.payload
  // @ts-expect-error no such event
  if (event?.event === 'gone') return
  // @ts-expect-error quantity is a number
  event?.payload.quantity satisfies string | undefined
}

export async function calls() {
  // @ts-expect-error the setting is called voice
  await session.configure({ tts: { voise: 'x' } })
  // @ts-expect-error speechId is read only
  new SpeechStart().speechId = 1
  // @ts-expect-error a chunk has words
  new SpeechChunk()
  // @ts-expect-error a step says how long it took
  session.reportStep({ kind: 'model', name: 'm' })
}

// @ts-expect-error a connection to a model has more to write
export class HalfAModel extends VoiceCore<object, object> { protected newUserTurn() { return {} } }

export class Tools extends OpenAIBrain {
  // @ts-expect-error a method is not a tool: use tool({ … })
  override get tools() { return [this.show] }
  show() { return 'shown' }
}

tool({
  name: 'show',
  description: 'Show it.',
  input: z.object({ name: z.string() }),
  // @ts-expect-error the input has no such field
  run: ({ nome }) => nome,
})

// @ts-expect-error a line to say is text
new Stage({ dispatch: () => {}, moves: [], onLanded: () => 5 })
// @ts-expect-error a stage needs a way to send
new Stage({ moves: [] })
