import type { Brain } from '../brain.ts'
import { SessionRejected } from '../errors.ts'
import { BrainAdapter } from '../internal/brain-adapter.ts'
import type { Clock, Timer } from '../internal/clock.ts'
import { runInCall, type CallContext } from '../internal/context.ts'
import { cutId, idForLog } from '../internal/log-text.ts'
import { log } from '../internal/logger.ts'
import { handled, isStrayPromise, refusePromises } from '../internal/promises.ts'
import { pyRepr } from '../internal/py-repr.ts'
import { isRefusedInit } from '../internal/refused-init.ts'
import { SessionRunner, type SessionFactory } from '../internal/runner.ts'
import { systemClock } from '../internal/system-clock.ts'
import { SocketWriter } from '../internal/writer.ts'
import type { Frame } from '../wire/frames.ts'
import { WireSerializer } from '../wire/serializer.ts'
import type { Channel, SessionSocket } from './channel.ts'
import { connect, type HostedConnection } from './connection.ts'
import { VOQALIZE_PUBLIC_KEYS } from './keys.ts'
import type { BrainFactory, Identity, RunSessionOptions } from './options.ts'
import { verifyTokenAt } from './token.ts'

/** How long the last messages may take to leave after the session has ended. */
export const FLUSH_TIMEOUT_MS = 5_000
/**
 * How long the peer may take nothing of what waits for it: as long as an unanswered ping takes to
 * end a connection, which is how Python's servers find a peer that stopped reading.
 */
export const STALL_TIMEOUT_MS = 40_000

/**
 * Runs one call over a socket that your server accepted, and returns when the call is over and
 * `onSessionEnd` has finished. Rejects with `SessionRejected` when the token is not good: close the
 * socket with code 4000 then.
 *
 * ```ts
 * await runSession(socket, { brain: () => new Concierge(), sessionId, token, expectAgent })
 * ```
 *
 * Call it as soon as the socket is open, before any `await`, or the first message may be lost.
 * Your server has to ping the socket, and close it when no answer comes: `runSession` does not, and a
 * caller that vanished without closing would otherwise keep its session for ever.
 *
 * `attach` does all of this for a Node HTTP server.
 */
export function runSession(socket: Channel | SessionSocket, options: RunSessionOptions): Promise<void> {
  return runSessionWith(socket, options, { clock: systemClock })
}

/** `runSession` with a clock, for the tests and the bench. `attach` goes through it too. @internal */
export function runSessionWith(
  socket: Channel | SessionSocket,
  options: RunSessionOptions,
  /** `stop` ends the session from this side, after its `onSessionEnd`. */
  internals: { readonly clock: Clock; readonly stop?: AbortSignal | undefined },
): Promise<void> {
  return handled(checkAndRun(socket, options, internals))
}

/** Everything up to the first `await` runs at once, so that no message is lost. */
async function checkAndRun(
  socket: Channel | SessionSocket,
  options: RunSessionOptions,
  { clock, stop }: { readonly clock: Clock; readonly stop?: AbortSignal | undefined },
): Promise<void> {
  // First of all: also a socket that is refused may fail before its owner has closed it.
  const connection = connect(socket)
  refusePromises(options, 'runSession')
  const { brain, sessionId, token, queueSize } = options
  const identity = identify(checkRules(options), sessionId, token, clock)
  const context = contextOf(sessionId, identity.agentId)
  await runConnection(connection, { factory: brainFactory(brain, identity, context, clock), context, queueSize, clock, stop })
}

/**
 * The session loop, without a token check: runner, writer and reader over one socket. The caller
 * has checked the token. `runSessionWith` and the conformance kit's `BrainServer` call it. It never
 * closes the socket, except to drop a dead peer. @internal
 */
export function hostSession(
  socket: Channel | SessionSocket,
  options: {
    readonly brain: BrainFactory
    readonly sessionId: string
    readonly identity: Identity
    readonly queueSize?: number | undefined
    readonly clock: Clock
  },
): Promise<void> {
  const { brain, sessionId, identity, queueSize, clock } = options
  const context = contextOf(sessionId, identity.agentId)
  return handled(
    // An async function, so that what `connect` throws is a rejection as well.
    (async () =>
      runConnection(connect(socket), { factory: brainFactory(brain, identity, context, clock), context, queueSize, clock }))(),
  )
}

const contextOf = (sessionId: string, agentId: string | null): CallContext => ({
  sessionId,
  agentId,
  turnId: null,
  turn: null,
})

/** Makes a new brain, and what runs it, for one session. @internal */
export function brainFactory(build: BrainFactory, identity: Identity, context: CallContext, clock: Clock): SessionFactory {
  return (emitter) => {
    const brain: Brain | undefined = runInCall(context, () => build(identity))
    // Without this, a factory that forgot its `return` fails much later and says nothing of the cause.
    if (typeof brain?.onUserMessage !== 'function') {
      if (runInCall(context, () => isStrayPromise(brain, 'the brain option'))) {
        throw new TypeError(
          'the brain option must return a new Brain at once, not a promise: it may not be async. ' +
            'Do what takes time in onSessionStart',
        )
      }
      throw new TypeError('the brain option must be a function that returns a new Brain')
    }
    return new BrainAdapter({ brain, emitter, context, clock })
  }
}

// ─── Who may call ────────────────────────────────────────────────────────────

/** What a connection must prove. @internal */
export interface Rules {
  readonly publicKeys: readonly string[]
  readonly allowUnverified: boolean
  /** Null with `allowUnverified`, which checks nothing. */
  readonly agents: ReadonlySet<string> | null
}

/** Reads the options, and throws for those that a plain JavaScript caller got wrong. @internal */
export function checkRules(options: Pick<RunSessionOptions, 'expectAgent' | 'publicKeys' | 'allowUnverified'>): Rules {
  const { expectAgent, publicKeys } = options
  // Only `true`: the text 'false' from an environment variable must not open the door.
  const allowUnverified = options.allowUnverified === true
  const expected = typeof expectAgent === 'string' ? [expectAgent] : expectAgent
  if (expected == null) {
    if (!allowUnverified) {
      throw new TypeError(
        'expectAgent is required: the id of the agent that this brain serves, or a list of them. ' +
          'Without it, anyone could point an agent of theirs at this URL.',
      )
    }
  } else if (expected.length === 0 || !expected.every((id) => typeof id === 'string' && id !== '')) {
    throw new RangeError('expectAgent must be an agent id, or a list of them; it was empty.')
  }
  const given = typeof publicKeys === 'string' ? [publicKeys] : (publicKeys ?? VOQALIZE_PUBLIC_KEYS)
  const keys = given.filter((key) => key?.trim())
  if (keys.length === 0 && !allowUnverified) {
    throw new RangeError('publicKeys was empty: there is no key to check the token with.')
  }
  return { publicKeys: keys, allowUnverified, agents: allowUnverified ? null : new Set(expected) }
}

function identify(rules: Rules, sessionId: string, token: string | null | undefined, clock: Clock): Identity {
  if (rules.agents === null) return { agentId: null }
  const claims = verifyTokenAt(token, sessionId, rules, clock)
  if (claims === null) throw new SessionRejected(`unauthorized session ${idForLog(sessionId)}`)
  const claim = claims['agent_id'] ?? ''
  const agentId = typeof claim === 'object' ? '' : String(claim) // no agent's id is an object
  if (!rules.agents.has(agentId)) {
    log.warning(`session: token is for agent ${pyRepr(cutId(agentId))}, not one this brain serves; rejected ${idForLog(sessionId)}`)
    throw new SessionRejected(`session ${idForLog(sessionId)} is for another agent`)
  }
  return { agentId }
}

// ─── The loop ────────────────────────────────────────────────────────────────

/** Runs one session until it ends, the socket closes or `stop` aborts. @internal */
export async function runConnection(
  connection: HostedConnection,
  options: {
    readonly factory: SessionFactory
    readonly context: CallContext
    readonly queueSize?: number | undefined
    readonly clock: Clock
    readonly stop?: AbortSignal | undefined
  },
): Promise<void> {
  const { factory, context, clock, stop } = options
  const over = Promise.withResolvers<void>()
  const end = (): void => over.resolve()
  let gone = false

  const serializer = new WireSerializer()
  // After an End, Python waits for the next event of the socket. Here the session is over when it is closed.
  const host = { signalReady: () => writer.ready(), closeSession: end }
  // 0 is "not set", as in Python.
  const runner = new SessionRunner({ factory, host, context, clock, bulkMax: options.queueSize || undefined })
  const stall = new StallWatch(clock, () => {
    log.warning('session: the peer has stopped reading; dropping the connection')
    connection.terminate()
  })
  const writer = new SocketWriter({
    connection: {
      get bufferedAmount() {
        return connection.bufferedAmount
      },
      send: (payload) => {
        const sent = connection.send(payload)
        return connection.droppable ? stall.watch(sent) : sent
      },
    },
    runner,
    serializer,
    clock,
  })

  const receive = (payload: Uint8Array | null): void => {
    if (payload === null) return log.warning('session: received TEXT frame; ignoring')
    if (payload.length === 0) return
    let frame: Frame | null
    try {
      frame = serializer.deserializeMessage(payload)
    } catch (error) {
      if (isRefusedInit(error) && runner.refuse(error)) return
      return log.error('session: malformed payload; skipping', error)
    }
    // Null: a kind of frame that this version does not know.
    if (frame === null) return
    try {
      runner.enqueueInbound(frame)
    } catch (error) {
      // Too many control frames wait. Python's session ends with this error too.
      over.reject(error)
    }
  }

  runner.start()
  runInCall(context, () =>
    connection.open({
      message: receive,
      closed: () => {
        gone = true
        runner.disconnected()
        writer.stop()
        end()
      },
    }),
  )
  stop?.addEventListener('abort', end)
  if (stop?.aborted) end()
  try {
    await over.promise
  } finally {
    stop?.removeEventListener('abort', end)
    await runner.cancel()
    if (!gone) await writer.flush(FLUSH_TIMEOUT_MS)
    // Closing politely would wait for a peer that takes nothing.
    if (!gone && stall.waiting) connection.terminate()
    writer.stop()
    runner.release()
    stall.stop()
    connection.release()
  }
}

/** Notices that nothing of what was sent leaves any more. */
class StallWatch {
  readonly #clock: Clock
  readonly #onStall: () => void
  #unsent = 0
  /** When something was last sent, or began to wait. */
  #since = 0
  #timer: Timer | null = null

  constructor(clock: Clock, onStall: () => void) {
    this.#clock = clock
    this.#onStall = onStall
  }

  get waiting(): boolean {
    return this.#unsent > 0
  }

  watch(sent: Promise<void>): Promise<void> {
    if (this.#unsent++ === 0) this.#since = this.#clock.now()
    this.#timer ??= this.#clock.setTimer(this.#look, STALL_TIMEOUT_MS)
    const settled = (): void => {
      this.#unsent--
      this.#since = this.#clock.now()
    }
    sent.then(settled, settled)
    return sent
  }

  stop(): void {
    this.#timer?.cancel()
  }

  readonly #look = (): void => {
    this.#timer = null
    if (this.#unsent === 0) return
    const left = this.#since + STALL_TIMEOUT_MS - this.#clock.now()
    if (left <= 0) this.#onStall()
    else this.#timer = this.#clock.setTimer(this.#look, left)
  }
}
