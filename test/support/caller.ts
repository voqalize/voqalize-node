/**
 * Voqalize's side of a call, for tests over real sockets: dials a brain, sends frames and collects
 * what comes back. Nothing waits for a fixed time: `until` looks again after every frame.
 */
import { WebSocket, type ClientOptions } from 'ws'
import {
  Capability,
  FinalizeFrame,
  InterruptionFrame,
  SessionStartFrame,
  SpeechChunkFrame,
  UserMessageFrame,
  WireSerializer,
  type Frame,
} from '../../src/wire/index.ts'

const codec = new WireSerializer()
/** Only a call that is stuck ever takes this long. */
const LIMIT_MS = 5_000

export class Caller implements Disposable {
  readonly sessionId: string
  readonly ws: WebSocket
  /** Every frame that came, in order. */
  readonly frames: Frame[] = []
  /** Set when the socket has closed. 1006 when there was no closing handshake. */
  closed: { readonly code: number; readonly reason: string } | null = null
  readonly #watchers = new Set<() => void>()
  #turn = 1n

  constructor(url: string, sessionId: string, options: ClientOptions = {}) {
    this.sessionId = sessionId
    const at = new URL(url)
    at.searchParams.set('session_id', sessionId)
    this.ws = new WebSocket(at, { perMessageDeflate: false, ...options })
    this.ws.on('message', (data: Buffer) => {
      const frame = codec.deserializeMessage(data)
      if (frame !== null) this.frames.push(frame)
      this.#wake()
    })
    this.ws.on('open', () => this.#wake())
    this.ws.on('error', () => {})
    this.ws.on('close', (code, reason) => {
      this.closed = { code, reason: reason.toString() }
      this.#wake()
    })
  }

  /** Dials and starts the session. */
  static async start(url: string, sessionId: string, options?: ClientOptions): Promise<Caller> {
    const caller = new Caller(url, sessionId, options)
    await caller.until(() => caller.ws.readyState === WebSocket.OPEN, 'the socket is open')
    caller.send(new SessionStartFrame({
      sessionId, turnId: caller.#turn, init: { caller: sessionId }, capabilities: new Set(Object.values(Capability)),
    }))
    return caller
  }

  send(frame: Frame): void {
    this.ws.send(codec.serialize(frame))
  }

  /** The caller says something. Returns its turn. */
  say(text: string): bigint {
    this.send(new UserMessageFrame({ turnId: ++this.#turn, text }))
    return this.#turn
  }

  /** The caller talks over everything said so far. */
  interrupt(): void {
    this.send(new InterruptionFrame({ throughTurn: this.#turn }))
  }

  heard(speechId: bigint, text: string): void {
    this.send(new FinalizeFrame({ speechId, heardText: text }))
  }

  /** All the words that came for one turn, or for every turn. */
  words(turnId?: bigint): string {
    const ids = new Set(this.frames.flatMap((f) =>
      f.frame === 'SpeechStartFrame' && (turnId === undefined || f.turnId === turnId) ? [f.speechId] : []))
    return this.chunks().filter((f) => ids.has(f.speechId)).map((f) => f.text).join('')
  }

  chunks(): SpeechChunkFrame[] {
    return this.frames.filter((f): f is SpeechChunkFrame => f.frame === 'SpeechChunkFrame')
  }

  /** Waits until all speech of this turn has ended, and there was some. */
  async answered(turnId: bigint): Promise<string> {
    await this.until(() => {
      const mine = this.frames.flatMap((f) => (f.frame === 'SpeechStartFrame' && f.turnId === turnId ? [f.speechId] : []))
      return mine.length > 0 && mine.every((id) => this.frames.some((f) => f.frame === 'SpeechEndFrame' && f.speechId === id))
    }, `turn ${turnId} is answered`)
    return this.words(turnId)
  }

  async until(ready: () => boolean, what: string, limitMs = LIMIT_MS): Promise<void> {
    if (ready()) return
    await new Promise<void>((resolve, reject) => {
      const done = (settle: () => void): void => {
        clearTimeout(limit)
        this.#watchers.delete(look)
        settle()
      }
      const look = (): void => {
        if (ready()) done(resolve)
      }
      const limit = setTimeout(() => {
        const state = this.closed === null ? 'open' : `closed with ${this.closed.code}`
        done(() => reject(new Error(`${this.sessionId}: waited ${limitMs} ms until ${what}; ${this.frames.length} frames came, the socket is ${state}`)))
      }, limitMs)
      this.#watchers.add(look)
    })
  }

  /** Hangs up properly. */
  async hangUp(): Promise<void> {
    this.ws.close(1000)
    await this.until(() => this.closed !== null, 'the socket is closed')
  }

  [Symbol.dispose](): void {
    this.ws.terminate()
  }

  #wake(): void {
    for (const look of [...this.#watchers]) look()
  }
}
