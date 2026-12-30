import type { Session } from '../session.ts'

/**
 * Where a brain keeps its session. A registered symbol, not a private field or a WeakMap: the
 * brain may extend the `Brain` of another copy of this package.
 */
const SESSION = Symbol.for('voqalize.brain.session')

export function sessionOf(brain: object): Session | null {
  return (brain as { [SESSION]?: Session })[SESSION] ?? null
}

/** Called once, when the call starts and before any callback runs. */
export function bindSession(brain: object, session: Session): void {
  Object.defineProperty(brain, SESSION, { value: session, configurable: true, enumerable: false })
}
