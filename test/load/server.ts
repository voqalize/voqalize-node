/** The process under load: one brain per call under `attach`. `run.ts` starts it and asks it what it holds. */
import { getEventListeners } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { monitorEventLoopDelay } from 'node:perf_hooks'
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
import { CHUNKS } from './crossed.ts'
import { record, silences, type Silences } from './tape.ts'

/** What the process holds, once its garbage is gone. */
export interface Holds {
  readonly heapBytes: number
  /** Sockets, timers and the like, by kind. */
  readonly resources: Record<string, number>
  /** On the process, the server and the signal of `attach`. */
  readonly listeners: { readonly process: number; readonly server: number; readonly signal: number }
  /** Since the last time it was asked. */
  readonly silences: Silences
  /** How late the timers were, half of them and 99% of them, in ms: how busy the process was. */
  readonly loopDelayMs: readonly [number, number]
  readonly brains: { readonly made: number; readonly ended: number }
}
export type ToRunner = { readonly port: number } | Holds

const brains = { made: 0, ended: 0 }

/**
 * Says the name of its call and of its turn in every chunk. It waits between them, or has 20 at once
 * again and again until it is cut when the message says `flood`.
 */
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
    while (msg.text.startsWith('flood')) {
      for (let i = 0; i < 20; i++) yield new SpeechChunk(`${this.#caller} ${msg.text} `)
      // A generator that never waits holds the whole process, as in Python.
      await new Promise((resolve) => setTimeout(resolve, 2))
    }
    for (let i = 0; i < CHUNKS; i++) {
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

const listenersOf = (emitter: NodeJS.EventEmitter): number =>
  emitter.eventNames().reduce((sum, name) => sum + emitter.listenerCount(name), 0)

record()
const loop = monitorEventLoopDelay({ resolution: 1 })
loop.enable()
const server = createServer()
const stop = new AbortController()
const send = (message: ToRunner): void => void process.send?.(message)

process.on('message', (ask: 'measure' | 'stop') => {
  if (ask === 'stop') {
    process.disconnect?.()
    server.close()
    return
  }
  void (async () => {
    // First, because the garbage of the tape must not count.
    const loopDelayMs = [loop.percentile(50) / 1e6, loop.percentile(99) / 1e6] as const
    const cuts = silences()
    // Twice, with a pause: what a finalizer lets go is garbage of the next round.
    for (let i = 0; i < 2; i++) {
      await nextRound()
      globalThis.gc?.()
    }
    loop.reset()
    send({
      heapBytes: process.memoryUsage().heapUsed,
      resources: count(process.getActiveResourcesInfo()),
      listeners: { process: listenersOf(process), server: listenersOf(server), signal: getEventListeners(stop.signal, 'abort').length },
      silences: cuts,
      loopDelayMs,
      brains: { ...brains },
    })
  })()
})

// The runner is gone: this process must not outlive it.
process.on('disconnect', () => process.exit())

attach(server, { path: '/brain', brain: () => new LoadBrain(), allowUnverified: true, signal: stop.signal })
server.listen(0, '127.0.0.1', () => send({ port: (server.address() as AddressInfo).port }))
