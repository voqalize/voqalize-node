import type { Color } from './wire/index.ts'

/** Methods of an interface have no body: the class that implements it says whether they are stubs. */
export interface Doc extends Iterable<string> {
  readonly title: string
  readonly color?: Color | null | undefined
  onSave?: ((path: string) => void) | undefined
  readonly pages: number
  save(path: string): Promise<void>
  close(): void
}

export type Items = Doc | readonly Doc[]

/** A value and a type of one name that is not an enum. */
export interface Cue {
  readonly verb: string
}
export const Cue = (verb: string): Cue => ({ verb })

/** The same with a value that is no function. */
export interface Unit {
  readonly name: string
}
export const Unit: Unit = { name: 'ms' }

/** Called, made with `new` and indexed: all in the item's own signature. */
export interface Lookup {
  (key: string): number
  new (size: number): Lookup
  [key: string]: unknown
}
