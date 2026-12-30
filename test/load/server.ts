/** The process under load: one brain per call under `attach`. `run.ts` starts it and asks it what it holds. */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { setImmediate as nextRound } from 'node:timers/promises'
import {
  attach,
  Brain,
  SpeechChunk,
  SpeechEnd,
  SpeechStart,
  type Session,
  type Speech,
  type Turn,
  type UserMessage,
} from '../../src/index.ts'

/** What the process holds, once its garbage is gone. */
export interface Holds {
  readonly heapBytes: number
  /** Sockets, timers and the like, by kind. */
  readonly resources: Record<string, number>
  readonly listeners: number
  readonly brains: { readonly made: number; readonly ended: number }
}
export type ToRunner = { readonly port: number } | Holds

const brains = { made: 0, ended: 0 }

/** Says the name of its call and of its turn in every chunk, and waits between them. */
class LoadBrain extends Brain {
  #caller = ''

  constructor() {
    super()
    brains.made++
  }

  override onSessionStart(session: Session): void {
    this.#caller = String(session.init['caller'])
  }

  override greet(): string {
    return `${this.#caller} greeting `
  }

  override async *onUserMessage(_: Session, msg: UserMessage, turn: Turn): AsyncGenerator<Speech, void, void> {
    yield new SpeechStart()
    for (let i = 0; i < 8; i++) {
      yield new SpeechChunk(`${this.#caller} ${msg.text} `)
      await turn.race(i % 2 === 0 ? nextRound() : new Promise((resolve) => setTimeout(resolve, 5)))
    }
    // After all that waiting, a message must still go with this call and this turn.
    this.session.sendRtvi('server-message', { caller: this.#caller, said: msg.text })
    yield new SpeechEnd()
  }

  override async onSessionEnd(): Promise<void> {
    await nextRound()
    brains.ended++
  }
}

const count = (names: readonly string[]): Record<string, number> => {
  const counts: Record<string, number> = {}
  for (const name of names) counts[name] = (counts[name] ?? 0) + 1
  return counts
}

const server = createServer()
const send = (message: ToRunner): void => void process.send?.(message)

process.on('message', (ask: 'measure' | 'stop') => {
  if (ask === 'stop') {
    process.disconnect?.()
    server.close()
    return
  }
  void (async () => {
    // Twice, with a pause: what a finalizer lets go is garbage of the next round.
    for (let i = 0; i < 2; i++) {
      await nextRound()
      globalThis.gc?.()
    }
    send({
      heapBytes: process.memoryUsage().heapUsed,
      resources: count(process.getActiveResourcesInfo()),
      listeners: [process, server].flatMap((e) => e.eventNames().map((name) => e.listenerCount(name))).reduce((a, b) => a + b, 0),
      brains: { ...brains },
    })
  })()
})

// The runner is gone: this process must not outlive it.
process.on('disconnect', () => process.exit())

attach(server, { path: '/brain', brain: () => new LoadBrain(), allowUnverified: true })
server.listen(0, '127.0.0.1', () => send({ port: (server.address() as AddressInfo).port }))
