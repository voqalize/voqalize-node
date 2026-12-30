export { Color } from './wire/index.ts'
export { Base, Child, Oops, Choice } from './classes.ts'
export type { Doc, Items, Lookup } from './types.ts'
export { DocHolder } from './holder.ts'
export { Cue, Unit } from './types.ts'
export { Later, Pair, Panel } from './factories.ts'
export { double, declared, makeOptions, pick, type Options } from './functions.ts'
export type { Thing } from './constants.ts'
export { DATA, FOLDER, KITS, LIMIT, OBJECTS, SIDES, TABLE, renamed as publicName } from './constants.ts'

/** @internal */
export class Hidden {}
/** @internal */
export const HIDDEN = 1
