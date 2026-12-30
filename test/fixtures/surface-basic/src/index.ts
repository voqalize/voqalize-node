export { Color } from './wire/index.ts'
export { Base, Child, Oops, Choice } from './classes.ts'
export type { Doc, Items, Lookup } from './types.ts'
export { DocHolder } from './holder.ts'
export { Cue } from './types.ts'
export { double, declared, makeOptions, pick, type Options } from './functions.ts'
export { LIMIT, TABLE, renamed as publicName } from './constants.ts'

/** @internal */
export class Hidden {}
/** @internal */
export const HIDDEN = 1
