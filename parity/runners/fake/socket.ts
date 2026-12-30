/**
 * An in-memory socket that behaves like a `WebSocket` of the `ws` package where it matters:
 * - a message that arrives before anyone listens is lost, unless the socket is paused;
 * - `send` returns at once, its callback comes in a later event-loop round;
 * - `send` on a closed socket does not throw: only the callback gets the error;
 * - events are emitted from outside the session: listeners do not run in its async context.
 *
 * `hold(true)` is a peer that stopped reading. The first frame sent then still leaves our queues
 * (Python: the one `send` that blocks), and from there on `bufferedAmount` is above any limit a
 * writer may have, so a writer that respects a limit keeps the rest in its own queues.
 */
import { EventEmitter } from 'node:events'

const OPEN = 1
const CLOSED = 3
/** What `bufferedAmount` says while a frame is stuck: far above the SDK's 64 KiB. */
const STUCK_BYTES = 16 * 1024 * 1024

type SendDone = (error?: Error) => void

export class FakeSocket extends EventEmitter {
  readyState: number = OPEN
  /** Messages that arrived with nobody listening. */
  lost = 0
  /** The close code the SDK asked for, if it closed the socket. */
  closedBySdk: number | null = null

  #onActivity: () => void
  #sent: Uint8Array[] = []
  #stuck: { data: Uint8Array; done: SendDone | undefined }[] = []
  #unconfirmed = 0
  #held = false
  #paused = false
  #waiting: Uint8Array[] = []

  constructor(onActivity: () => void = () => {}) {
    super()
    this.#onActivity = onActivity
  }

  // ─── The SDK's side ─────────────────────────────────────────────────────────

  get bufferedAmount(): number {
    return this.#stuck.length > 0 ? STUCK_BYTES : this.#unconfirmed
  }

  send(data: Uint8Array, options?: { binary?: boolean } | SendDone, callback?: SendDone): void {
    const done = typeof options === 'function' ? options : callback
    if (!(data instanceof Uint8Array)) throw new TypeError('a frame must be sent as bytes')
    if (this.readyState !== OPEN) {
      setImmediate(() => done?.(new Error('WebSocket is not open')))
      return
    }
    this.#onActivity()
    const copy = data.slice()
    if (this.#held) this.#stuck.push({ data: copy, done })
    else this.#deliver(copy, done)
  }

  close(code = 1005): void {
    if (this.readyState !== OPEN) return
    this.closedBySdk = code
    this.drop(code)
  }

  terminate(): void {
    this.close(1006)
  }

  ping(): void {}

  pause(): void {
    this.#paused = true
  }

  resume(): void {
    this.#paused = false
    if (this.#waiting.length > 0) setImmediate(() => this.#flush())
  }

  // ─── The case's side ────────────────────────────────────────────────────────

  /** One message from Voqalize. */
  receive(data: Uint8Array): void {
    this.#waiting.push(data)
    setImmediate(() => this.#flush())
  }

  hold(on: boolean): void {
    this.#held = on
    if (on) return
    for (const { data, done } of this.#stuck.splice(0)) this.#deliver(data, done)
  }

  /** The connection is gone. */
  drop(code = 1006): void {
    if (this.readyState === CLOSED) return
    this.readyState = CLOSED
    for (const { done } of this.#stuck.splice(0)) setImmediate(() => done?.(new Error('the socket closed')))
    setImmediate(() => {
      this.#onActivity()
      this.emit('close', code, Buffer.alloc(0))
    })
  }

  /** The frames written since the last call. */
  take(): Uint8Array[] {
    return this.#sent.splice(0)
  }

  #deliver(data: Uint8Array, done: SendDone | undefined): void {
    this.#sent.push(data)
    this.#unconfirmed += data.length
    setImmediate(() => {
      this.#unconfirmed -= data.length
      done?.()
    })
  }

  #flush(): void {
    while (!this.#paused && this.#waiting.length > 0) {
      const data = Buffer.from(this.#waiting.shift()!)
      this.#onActivity()
      if (!this.emit('message', data, true)) this.lost++
    }
  }
}
