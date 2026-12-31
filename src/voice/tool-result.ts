/**
 * How both ready-made brains go through the result of a tool. A part that is not told has a sentence of ours in its
 * place, so that the model does not take the result for complete.
 */
import { log } from '../internal/logger.ts'
import { catchPromise } from '../internal/promises.ts'
import { attempt } from '../internal/safe-text.ts'

/** The levels that a response may have, itself included. pydantic, which writes it in Python, has the same. */
export const MAX_LEVELS = 254
export const MAX_VALUES = 1_000_000
export const MAX_TEXT = 16_000_000

const TOO_MANY = '[left out: the result has more than 1,000,000 values]'
const TOO_LONG = '[left out: the result has more than 16,000,000 characters of text]'
const TOO_DEEP = '[left out: nested too deeply]'
/** "Elsewhere", since the fields of an object may reach the model in another order. */
const TOLD = '[left out: already shown elsewhere in this result]'
const UNREADABLE = '[left out: it could not be read]'
/** The name of the field that stands for all that an object leaves out after a million values, or a free one like it. */
const REST = '[left out]'

/** Its text, which any request can hold: half an emoji, which an API refuses, is U+FFFD. */
export const textOf = (value: unknown): string => {
  catchPromise(value)
  return attempt(() => (Array.isArray(value) ? listText(value) : String(value)), UNREADABLE).toWellFormed()
}

/** More values than any list has that is meant as the key of a `Map`. */
const MAX_KEY_VALUES = 1000

/**
 * `1,2,3` for `[1, [2, 3]]`, as `String` and Python write a list that is a key. But `String` has no end for a list
 * that holds the next one twice, and so on: one that is too long has the short name of an object, `[object Array]`.
 */
function listText(list: readonly unknown[]): string {
  const texts: string[] = []
  let left = MAX_KEY_VALUES
  const add = (items: readonly unknown[]): boolean => {
    for (const item of items) {
      catchPromise(item)
      if (left-- === 0) return false
      if (!Array.isArray(item)) texts.push(String(item ?? ''))
      else if (!add(item)) return false
    }
    return true
  }
  return add(list) ? texts.join() : Object.prototype.toString.call(list)
}

/** For a function: not its code, which `String` gives. */
export const functionText = (value: { readonly name: unknown }): string => `<function ${attempt(() => String(value.name), '')}>`.toWellFormed()

/** In place of a field whose getter throws. */
const unreadable = Symbol('unreadable')

/** The fields of an object, for `Walk.fields`. One whose getter throws does not take the others with it. */
export function* fieldsOf(value: object): Generator<[string, unknown], void, void> {
  for (const key of Object.keys(value)) yield [key, attempt(() => (value as Record<string, unknown>)[key], unreadable)]
}

/**
 * One walk through one result, which writes a `T` for each value: a text of JSON for OpenAI, a copy for Gemini.
 *
 * JSON has no references, so an object that is there twice is told twice, as in Python. But these are left out:
 * - an object inside itself, and from the first such circle on each one that was told before. Of friends who list each
 *   other every path would be told otherwise, and ten of them block the process for many seconds;
 * - each list and object that comes after a million values, lists and objects counted. Twenty lists, each with the
 *   next one twice in it, are as many. Plain values of what is being read already stay, as in Python. Places of an array
 *   that nobody filled count as well, and after the million the rest of such an array goes: `rows[id] = row` may have
 *   a billion of them;
 * - each text that is longer than what is left of 16 million characters. Rows that share one long text take no memory
 *   until they are written, and then all that there is;
 * - a list or an object below 254 levels, the response around the result included;
 * - what throws when it is read.
 *
 * Python fails for the first, the third on OpenAI, and the last. One sentence stands for neighbours in a list that are
 * left out for one reason, and for all that an object leaves out after the million: a million sentences would be
 * longer than the result.
 */
export class Walk<T> {
  readonly #tell: (text: string) => T
  /** The objects around the one that is read now. */
  readonly #around = new Set<object>()
  readonly #told = new Set<object>()
  readonly #maxAround: number
  readonly #reasons = new Set<string>()
  #hasCircle = false
  #hasPromise = false
  #values: number
  /** How many characters may still be told. */
  #room: number
  /** Why the value that was read last is left out itself, or null. */
  #left: string | null = null

  /** `tell` writes a text. `levels` is 1 when the response around the result is not walked through, and else 0. */
  constructor(tell: (text: string) => T, levels: 0 | 1) {
    this.#tell = tell
    this.#maxAround = MAX_LEVELS - levels
    // The response is no value of the result.
    this.#values = levels - 1
    // Nor is its name for it text of the result.
    this.#room = MAX_TEXT + (levels === 0 ? 'result'.length : 0)
  }

  #leave(reason: string): T {
    this.#reasons.add(reason)
    this.#left = reason
    return this.#tell(reason)
  }

  /** What `read` makes of a value. It may throw when a `toJSON` or a proxy of the developer's does. */
  value(value: unknown, read: () => T): T {
    this.#values++
    this.#left = null
    if (value === unreadable) return this.#leave(UNREADABLE)
    this.#catch(value)
    try {
      return read()
    } catch {
      return this.#leave(UNREADABLE)
    }
  }

  /** A text, which any request can hold: see `textOf`. */
  text(text: string): T {
    return this.measured(text, (fits) => this.#tell(fits.toWellFormed()))
  }

  /** What `tell` makes of a text, when there is room for it. */
  measured(text: string, tell: (text: string) => T): T {
    if (text.length > this.#room) return this.#leave(TOO_LONG)
    this.#room -= text.length
    return tell(text)
  }

  /** Bytes as text. They are not read at all when even the shortest text that they can be is too long. */
  bytes(value: ArrayBuffer | Uint8Array): T {
    if (value.byteLength / 3 > this.#room) return this.#leave(TOO_LONG)
    return this.text(new TextDecoder('utf-8', { ignoreBOM: true }).decode(value))
  }

  /** Nobody else waits for a promise in a result, and one that fails would end the process with all its calls. */
  #catch(value: unknown): void {
    if (catchPromise(value)) this.#hasPromise = true
  }

  /** Goes into a list or an object with `read`. */
  into(value: object, read: () => T): T {
    this.#catch(value) // a `toJSON` may give one
    this.#hasCircle ||= this.#around.has(value)
    if (this.#hasCircle && this.#told.has(value)) return this.#leave(TOLD)
    if (this.#around.size >= this.#maxAround) return this.#leave(TOO_DEEP)
    if (this.#values > MAX_VALUES) return this.#leave(TOO_MANY)
    this.#around.add(value)
    this.#told.add(value)
    try {
      const made = read()
      this.#left = null
      return made
    } catch (error) {
      this.#told.delete(value)
      throw error
    } finally {
      this.#around.delete(value)
    }
  }

  /** The items of a list, each made by `make`. */
  list(items: Iterable<unknown>, make: (item: unknown, i: number) => T): T[] {
    const made: T[] = []
    let before: string | null = null
    const add = (each: T): void => {
      if (this.#left === null || this.#left !== before) made.push(each)
      before = this.#left
    }
    let i = 0
    this.#each(items, (item) => {
      const isGap = item === undefined && Array.isArray(items) && !Object.hasOwn(items, i)
      if (isGap && this.#values >= MAX_VALUES) {
        add(this.#leave(TOO_MANY))
        return false
      }
      add(make(item, i++))
      return true
    }, (reason) => add(this.#leave(reason)))
    return made
  }

  /** The fields of an object, each made by `make`. */
  fields<K>(entries: Iterable<readonly [K, unknown]>, nameOf: (key: K) => string, make: (item: unknown, name: string) => T): [name: string, made: T][] {
    const fields: [string, T][] = []
    const names = new Set<string>()
    const ours: [string, T][] = []
    const leave = (sentence: T): void => {
      const field: [string, T] = [REST, sentence]
      fields.push(field)
      ours.push(field)
    }
    const rest = new Set<string>()
    /** One notice for all fields that go for one reason. */
    const leaveOnce = (reason: string, sentence: () => T): void => {
      if (!rest.has(reason)) leave(sentence())
      rest.add(reason)
    }
    this.#each(entries, ([key, item]) => {
      const name = nameOf(key)
      if (name.length > this.#room) {
        leaveOnce(TOO_LONG, () => this.#leave(TOO_LONG))
        return true
      }
      this.#room -= name.length
      const made = make(item, name)
      if (this.#left !== TOO_MANY) {
        fields.push([name, made])
        names.add(name)
      } else leaveOnce(TOO_MANY, () => made)
      return true
    }, (reason) => leave(this.#leave(reason)))
    // Only now are all names known. The developer may have a field with the name of ours, and the model must read both.
    let n = 1
    for (const field of ours) {
      while (names.has(field[0])) field[0] = `[left out ${++n}]`
      names.add(field[0])
    }
    return fields
  }

  #each<I>(items: Iterable<I>, visit: (item: I) => boolean, end: (reason: string) => void): void {
    try {
      for (const item of items) if (!visit(item)) return
    } catch {
      end(UNREADABLE) // an iterator of the developer's; what it gave before stays
    }
  }

  /** Says in the log which limits applied, and never what was in the result. */
  report(tool: string): void {
    if (this.#hasPromise) log.warning(`tool ${tool}: its result holds a promise, and the model does not get what comes of it. Is an await missing?`)
    const limits = [
      ...(this.#reasons.delete(TOO_MANY) ? [`${MAX_VALUES.toLocaleString('en-US')} values`] : []),
      ...(this.#reasons.delete(TOO_LONG) ? [`${MAX_TEXT.toLocaleString('en-US')} characters of text`] : []),
      ...(this.#reasons.delete(TOO_DEEP) ? [`${MAX_LEVELS} levels`] : []),
    ]
    if (limits.length > 0) log.warning(`tool ${tool}: its result has more than ${limits.join(' and more than ')}, so the model does not get all of it`)
    if (this.#reasons.size > 0) log.debug(`tool ${tool}: not all of its result is told to the model: ${[...this.#reasons].join(' ')}`)
  }
}
