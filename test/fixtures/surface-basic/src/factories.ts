import { notImplemented } from './internal/not-implemented.ts'

/** A function and a type of one name: the function makes one. */
export interface Panel {
  readonly foo: number
  readonly bar?: string | undefined
}
export function Panel(foo: number, bar = 'b'): Panel {
  return { foo, bar }
}

/** The same, not written yet: nothing fills its fields. */
export interface Later {
  readonly when: string
}
export function Later(_when: string): Later {
  return notImplemented('Later')
}

export type Pair = readonly [number, number]
export function Pair(a: number): Pair {
  return [a, a]
}
