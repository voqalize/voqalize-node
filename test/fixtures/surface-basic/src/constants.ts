import { fileURLToPath } from 'node:url'

export const LIMIT = 220
export const TABLE: Readonly<Record<string, number>> = Object.freeze({ a: 1 })
/** Plain data, a set in it. */
export const SIDES: Readonly<Record<string, ReadonlySet<string>>> = { page: new Set(['b', 'a']), brain: new Set() }
export const DATA: readonly (number | string)[] = [1.5, 'é']
/** Objects of a named type: Python writes its class into the value. */
export const OBJECTS: Readonly<Record<string, Thing>> = { a: { size: 1 } }
export interface Thing { readonly size: number }
/** Folders of this machine. The first holds kits. */
export const KITS: string = fileURLToPath(new URL('./kits', import.meta.url))
export const FOLDER: string = fileURLToPath(new URL('.', import.meta.url))
export const renamed = 'x'
