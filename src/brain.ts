import type { ErrorSignal, Finalize, RTVIMessage, Speaking, Turn, UserIdle, UserMessage } from './events.ts'
import { sessionOf } from './internal/brain-session.ts'
import type { Session } from './session.ts'

/**
 * Your agent's side of one call: extend it, and write `onUserMessage`.
 *
 * ```ts
 * class Concierge extends Brain {
 *   override greet() { return 'Hi! What can I do for you?' }
 *   override async *onUserMessage(session: Session, msg: UserMessage, { signal }: Turn) {
 *     yield new SpeechStart()
 *     for await (const text of this.llm(msg.text, { signal })) yield new SpeechChunk(text)
 *     yield new SpeechEnd()
 *   }
 * }
 * ```
 *
 * Every call gets a new brain, so keep the conversation and the call's state on it. An error in a
 * callback is logged and ends that turn; it never reaches another call.
 */
export abstract class Brain {
  /** The call. Throws until it has started, so do not read it in the constructor. */
  get session(): Session {
    const session = sessionOf(this)
    if (session === null) {
      throw new Error(
        `${this.constructor.name}.session was read before the session started. It is set by the ` +
          `SDK when Voqalize opens the call, so it is available in every hook and every tool — but ` +
          `not in the constructor.`,
      )
    }
    return session
  }

  /**
   * The call has begun and nothing has been said. Load what the call needs here. If it throws, the
   * call ends.
   */
  onSessionStart(_session: Session): Promise<void> | void {}

  /** The opening line, or null to let the caller speak first. If it throws, the call ends. */
  greet(_session: Session): Promise<string | null | void> | string | null | void {
    return null
  }

  /**
   * The caller said something: answer it. Usually an `async *` method that yields speech. Pass
   * `turn.signal` to whatever you wait for, so that it stops when the caller talks over you.
   */
  abstract onUserMessage(session: Session, msg: UserMessage, turn: Turn): Speaking

  /** The caller has gone quiet. Speak, end the call, or do nothing, which is the default. */
  onUserIdle(_session: Session, _idle: UserIdle, _turn: Turn): Speaking {}

  /**
   * The app sent a message. It cannot speak: use `session.dispatch()` or `session.sendRtvi()`.
   * Several may run at once.
   *
   * A message that is sent in the same instant as the caller hangs up may not arrive: what waits when the call
   * ends is dropped, with a warning in the log. Send what must not be lost, such as an order, to your own server.
   */
  onRtvi(_session: Session, _msg: RTVIMessage): Promise<void> | void {}

  /**
   * A piece of speech has played, or was cut. Keep `fin.heard` in your history. Later messages
   * wait for this callback, so keep it short.
   */
  onFinalize(_session: Session, _fin: Finalize): Promise<void> | void {}

  /** Something went wrong in the call outside your brain. Later messages wait for this callback. */
  onError(_session: Session, _error: ErrorSignal): Promise<void> | void {}

  /**
   * The call is over. Save what you need here: it gets up to five seconds. When the connection is closed
   * already, `session.configure()` and `session.cancelSpeech()` fail at once.
   *
   * It does not run for a call that was refused, for example because its `init` is not an object: such a call has no
   * session, and `onSessionStart` does not run either.
   */
  onSessionEnd(_session: Session): Promise<void> | void {}
}
