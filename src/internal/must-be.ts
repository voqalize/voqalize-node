/**
 * For a field that must be there. TypeScript says so when the code is compiled; plain JavaScript hears it here,
 * with the name of the field, and not later from a line that has nothing to do with it.
 */
export function mustBe(isGood: boolean, field: string, what: string): void {
  if (!isGood) throw new TypeError(`${field} must be ${what}`)
}

export const isText = (value: unknown): value is string => typeof value === 'string'
export const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null
/** Something to go through. A text is not meant, though it can be. */
export const isListed = (value: unknown): value is Iterable<unknown> => isObject(value) && Symbol.iterator in value
