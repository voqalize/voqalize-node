/** What is said, sent and shown in a call is logged at DEBUG only. */
import { expect, onTestFinished, test } from 'vitest'
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type Finalize, type RTVIMessage, type Session, type Speaking, type UserMessage } from '../../src/index.ts'
import { runSession } from '../../src/hosting/run-session.ts'
import { errorText } from '../../src/internal/logger.ts'
import { FinalizeFrame, InterruptionFrame, ResponseFrame, RTVIFrame, SessionStartFrame, UserMessageFrame } from '../../src/wire/frames.ts'
import { Capability } from '../../src/wire/vocabulary.ts'
import { openCall, startAgent, startCortex } from '../support/agent.ts'
import { Endpoint, until, VoiceSide } from '../support/net.ts'
import { captureLogs } from '../support/session.ts'

const init = { a: 'secret-init' }

class Chatty extends Brain {
  readonly got: unknown[] = []
  ended = false
  override onSessionStart(session: Session): void {
    this.got.push(session.init)
  }
  override greet(): string {
    return 'secret-greeting'
  }
  override async *onUserMessage(session: Session, msg: UserMessage): Speaking {
    this.got.push(msg.text)
    session.dispatch({ type: 'action', command: 'show', payload: { row: 'secret-action' } })
    await session.configure({ tts: { voice: 'secret-voice' } })
    yield new SpeechStart()
    yield new SpeechChunk('secret-answer')
    yield new SpeechEnd()
  }
  override onRtvi(_session: Session, msg: RTVIMessage): void {
    this.got.push(msg.data)
  }
  override onFinalize(_session: Session, fin: Finalize): void {
    this.got.push(fin.heard)
  }
  override onSessionEnd(): void {
    this.ended = true
  }
}

const capabilities = new Set(Object.values(Capability))
const start = new SessionStartFrame({ sessionId: 's', turnId: 1n, init, capabilities })

/** A call over each of the two ways to host a brain, not started yet. */
const hosts = {
  async runSession(brain: Brain) {
    const [mine, theirs] = Endpoint.pair()
    const over = runSession(mine, { brain: () => brain, sessionId: 's', allowUnverified: true })
    const voice = new VoiceSide(theirs)
    await voice.send(start)
    return { voice, hangUp: () => (theirs.close(), over) }
  },
  async serve(brain: Brain) {
    const cortex = await startCortex()
    const { run, stop } = startAgent(cortex, { brain: () => brain })
    const { voice } = await openCall(cortex, 's', init, capabilities)
    return { voice, hangUp: () => (stop(), run) }
  },
}

test.each(['runSession', 'serve'] as const)('%s: in a whole call, no line above DEBUG holds any of it', async (host) => {
  const logs = captureLogs()
  onTestFinished(() => logs.stop())
  const brain = new Chatty()
  const { voice, hangUp } = await hosts[host](brain)
  const sent: unknown[] = []
  const hear = async (kind: string) => {
    const frames = await voice.collectUntil((all) => all.some((frame) => frame.frame === kind))
    sent.push(...frames)
    return frames.at(-1)!
  }
  await hear('SpeechEndFrame')
  await voice.send(new RTVIFrame({ type: 'client-message', id: '1', data: { t: 'x', d: 'secret-event' } }))
  await voice.send(new UserMessageFrame({ turnId: 2n, text: 'secret-question' }))
  const request = await hear('ConfigureFrame')
  if (request.frame !== 'ConfigureFrame') throw new Error(request.frame)
  await voice.send(new ResponseFrame({ requestId: request.requestId }))
  await hear('SpeechEndFrame')
  await voice.send(new FinalizeFrame({ speechId: 1n, heardText: 'secret-heard' }))
  await voice.send(new InterruptionFrame({ throughTurn: 2n }))
  await until(() => brain.got.length === 4)
  await hangUp()

  // All of it was in the call.
  const seen = JSON.stringify([brain.got, sent], (_key, value: unknown) => (typeof value === 'bigint' ? String(value) : value))
  const secrets = new Set(seen.match(/secret-\w+/g))
  const names = ['init', 'greeting', 'event', 'question', 'action', 'voice', 'answer', 'heard']
  expect([...secrets].sort()).toEqual(names.map((name) => `secret-${name}`).sort())
  expect(brain.ended).toBe(true)
  const lines = logs.lines.filter(({ level }) => level !== 'DEBUG').map(({ message, error }) => `${message} ${error === undefined ? '' : errorText(error)}`)
  expect(lines.filter((line) => line.includes('secret'))).toEqual([])
})
