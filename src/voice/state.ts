/** What a `VoiceCore` keeps where our own adapters, the tests and the bench can reach it, and a customer cannot. */
import type { Clock } from '../internal/clock.ts'

export interface VoiceState {
  /** The conversation. Always this same array, edited in place. */
  readonly history: unknown[]
  clock: Clock
}

const states = new WeakMap<object, VoiceState>()

/** Called once, by the constructor of `VoiceCore`. */
export function keepState<S extends VoiceState>(brain: object, state: S): S {
  states.set(brain, state)
  return state
}

export function stateOf(brain: object): VoiceState {
  const state = states.get(brain)
  if (state === undefined) throw new TypeError('this brain is no VoiceCore of this copy of the package')
  return state
}
