import type { Clock } from '../internal/clock.ts'
import { runInCall, type CallContext } from '../internal/context.ts'
import { log } from '../internal/logger.ts'
import { handled } from '../internal/promises.ts'
import { SessionRunner, type SessionFactory } from '../internal/runner.ts'
import { systemClock } from '../internal/system-clock.ts'
import { PermanentClose, WireClosed } from '../wire/errors.ts'
import type { Frame } from '../wire/frames.ts'
import { WireSerializer } from '../wire/serializer.ts'
import { MultiplexedWire, type WireConfig } from '../wire/transport.ts'
import type { BrainFactory, ServeOptions } from './options.ts'
import { brainFactory } from './run-session.ts'

/**
 * Runs your brain without a public address: it connects to Voqalize, and every call of your agent
 * arrives on that one connection. It connects again when the connection drops.
 *
 * ```ts
 * await serve(() => new Concierge(), { apiKey, version: '1.4.0', cortexUrl, signal })
 * ```
 *
 * Pass `authorizationProvider` in place of `apiKey` to sign in with a token that expires.
 *
 * It returns when `signal` aborts, and rejects with `PermanentClose` when connecting again cannot
 * help, such as a refused key.
 */
export function serve(brain: BrainFactory, options: ServeOptions): Promise<void> {
  return serveWith(brain, options, { clock: systemClock, random: Math.random })
}

/** `serve` with a clock and a dice, for the tests. @internal */
export function serveWith(
  brain: BrainFactory,
  options: ServeOptions,
  internals: { readonly clock: Clock; readonly random: () => number },
): Promise<void> {
  // Nothing proves which agent a call is for, so its id is not claimed: the key is what Voqalize checks.
  const factoryFor = (context: CallContext): SessionFactory =>
    brainFactory(brain, { agentId: null }, context, internals.clock)
  return handled(serveSessions(factoryFor, options, internals))
}

/** `serve` for anything that handles the frames of a session: Python's `CortexAgent`. @internal */
export async function serveSessions(
  factoryFor: (context: CallContext) => SessionFactory,
  options: ServeOptions,
  internals: { readonly clock: Clock; readonly random: () => number },
): Promise<void> {
  const { version, cortexUrl, apiKey, authorizationProvider, signal } = options
  if ((apiKey == null) === (authorizationProvider == null)) {
    throw new RangeError('serve: pass exactly one of apiKey and authorizationProvider')
  }
  // Sent as they are, they would fail at every attempt, for ever.
  if (typeof version !== 'string' || typeof cortexUrl !== 'string') {
    throw new TypeError('serve: version and cortexUrl are required')
  }
  const config: WireConfig = {
    url: cortexUrl,
    headers: { 'X-Agent-Version': version, ...(apiKey == null ? {} : { Authorization: `Bearer ${apiKey}` }) },
    headersProvider:
      authorizationProvider == null ? null : () => ({ Authorization: headerFrom(authorizationProvider) }),
  }
  if (signal?.aborted) return
  const agent = new CortexAgent(factoryFor, config, internals, options.queueSize)
  const stop = (): void => agent.stop()
  signal?.addEventListener('abort', stop)
  try {
    await agent.run()
  } finally {
    signal?.removeEventListener('abort', stop)
  }
}

function headerFrom(provider: () => string): string {
  const header: unknown = provider()
  if (typeof header === 'string') return header
  throw new TypeError('serve: authorizationProvider must return the header at once, as text')
}

/** One session on the shared connection. */
interface Entry {
  /** The 16 bytes that name it in every message. */
  readonly id: Uint8Array
  readonly runner: SessionRunner
  readonly context: CallContext
  /** Nothing more of it goes out: the connection that it was on is gone, or it failed. */
  dropped: boolean
}

/** Python's `CortexAgent`: one connection, a runner for each session, and one writer that takes turns. */
class CortexAgent {
  readonly #factoryFor: (context: CallContext) => SessionFactory
  readonly #clock: Clock
  readonly #queueSize: number | undefined
  readonly #wire: MultiplexedWire
  readonly #serializer = new WireSerializer()
  /** By the name of the session. One that has ended is taken out; what it still had to say goes out. */
  readonly #sessions = new Map<string, Entry>()
  /** The sessions with something to send, the next one first. */
  readonly #ready = new Set<Entry>()
  /** Sessions that this side ended while the others go on. */
  readonly #leaving = new Set<Promise<void>>()
  #stopped = false
  readonly #stopping = Promise.withResolvers<void>()
  #wakeWriter = Promise.withResolvers<void>()

  constructor(
    factoryFor: (context: CallContext) => SessionFactory,
    config: WireConfig,
    internals: { readonly clock: Clock; readonly random: () => number },
    queueSize: number | undefined,
  ) {
    this.#factoryFor = factoryFor
    this.#clock = internals.clock
    // 0 is "not set", as in Python.
    this.#queueSize = queueSize || undefined
    this.#wire = MultiplexedWire.withInternals(config, () => this.#afterReconnect(), internals)
  }

  stop(): void {
    this.#stopped = true
    this.#stopping.resolve()
    this.#wakeWriter.resolve()
  }

  /** Resolves when it was stopped, and rejects when the connection is refused or a brain cannot be made. */
  async run(): Promise<void> {
    try {
      await Promise.race([this.#wire.start(), this.#stopping.promise])
      if (this.#stopped) return
      this.#write().catch((error: unknown) => log.error('cortex: the writer failed', error))
      await Promise.race([this.#read(), this.#stopping.promise])
    } finally {
      this.stop()
      await Promise.all([...this.#endAll(), ...this.#leaving])
      await this.#wire.close()
    }
  }

  async #read(): Promise<void> {
    for (;;) {
      let message: [Uint8Array, Uint8Array]
      try {
        message = await this.#wire.recv()
      } catch (error) {
        if (error instanceof PermanentClose) throw error
        if (!(error instanceof WireClosed)) log.error('cortex: wire.recv failed; stopping', error)
        return
      }
      if (this.#stopped) return
      const [id, payload] = message
      let frame: Frame | null
      try {
        frame = this.#serializer.deserializeMessage(payload)
      } catch (error) {
        log.error('cortex: malformed payload, skipping', error)
        continue
      }
      // Null: a kind of frame that this version does not know.
      if (frame !== null) this.#deliver(id, frame)
    }
  }

  #deliver(id: Uint8Array, frame: Frame): void {
    const name = nameOf(id)
    let entry = this.#sessions.get(name)
    if (entry === undefined) {
      if (frame.frame !== 'SessionStartFrame') {
        log.warning(`cortex: dropping ${frame.frame} for unknown session ${name}`)
        return
      }
      entry = this.#openSession(name, id)
    }
    try {
      entry.runner.enqueueInbound(frame)
    } catch (error) {
      // Too many control frames wait: a bug in this one call, which must not end the others.
      const { runner, context } = entry
      runInCall(context, () => log.error('cortex: the session failed; closing it', error))
      this.#sessions.delete(name)
      entry.dropped = true
      const left = runner.cancel().then(() => void this.#leaving.delete(left))
      this.#leaving.add(left)
    }
  }

  #openSession(name: string, id: Uint8Array): Entry {
    const context: CallContext = { sessionId: name, agentId: null, turnId: null, turn: null }
    const host = {
      signalReady: () => this.#markReady(entry),
      closeSession: () => {
        if (this.#sessions.get(name) === entry) this.#sessions.delete(name)
        log.info(`cortex: closed session ${name}`)
      },
    }
    const factory = this.#factoryFor(context)
    const runner = new SessionRunner({ factory, host, context, clock: this.#clock, bulkMax: this.#queueSize })
    const entry: Entry = { id, runner, context, dropped: false }
    this.#sessions.set(name, entry)
    runner.start()
    runInCall(context, () => log.info(`cortex: opened session ${name}`))
    return entry
  }

  #markReady(entry: Entry): void {
    this.#ready.add(entry)
    this.#wakeWriter.resolve()
  }

  /** One frame of each session in turn, so that one that talks a lot does not hold up the rest. */
  async #write(): Promise<void> {
    while (!this.#stopped) {
      const [entry] = this.#ready
      if (entry === undefined) {
        this.#wakeWriter = Promise.withResolvers()
        await this.#wakeWriter.promise
        continue
      }
      this.#ready.delete(entry)
      const { id, runner, context } = entry
      if (entry.dropped) continue
      const frame = runner.popOut()
      if (frame === null) continue
      let payload: Uint8Array | null = null
      try {
        payload = this.#serializer.serialize(frame)
      } catch (error) {
        runInCall(context, () => log.error('cortex: serialize failed', error))
      }
      try {
        if (payload !== null) await this.#wire.send(id, payload)
      } catch (error) {
        if (error instanceof WireClosed || error instanceof PermanentClose) return
        runInCall(context, () => log.error('cortex: wire.send failed', error))
      }
      if (!runner.outEmpty) this.#ready.add(entry)
    }
  }

  /** Voqalize ended the calls of the old connection when it dropped. They are never taken up again. */
  async #afterReconnect(): Promise<void> {
    if (this.#sessions.size === 0) return
    log.info(`cortex: reconnected, tearing down ${this.#sessions.size} sessions`)
    await Promise.all(this.#endAll())
  }

  #endAll(): Promise<void>[] {
    const entries = [...this.#sessions.values()]
    this.#sessions.clear()
    return entries.map((entry) => {
      entry.dropped = true
      return entry.runner.cancel()
    })
  }
}

/** The 16 bytes as Voqalize writes a session's id. */
function nameOf(id: Uint8Array): string {
  const hex = Buffer.from(id).toString('hex')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}
