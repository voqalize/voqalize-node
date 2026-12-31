/**
 * How deep JSON may be nested. The limit is fixed, so that the same message is taken or refused on
 * every machine: without it, that would depend on how much stack is left. Nothing here, and nothing
 * that reads or writes JSON in this SDK, calls itself once per level.
 */
import { pyRepr } from './py-repr.ts'
import { attempt } from './safe-text.ts'

/**
 * The most arrays and objects inside each other that a JSON text may have, on the way in and out.
 * It is counted from the outside of the whole message, so the fields of an action or an app event
 * have two levels fewer: they are in a payload, and that is in the message.
 */
export const MAX_LEVELS = 2000

/** The message, and the payload in it. */
const AROUND_A_FIELD = 2

/** Refused for its depth. The message says what was too deep, and never what is in it. */
export class TooDeepError extends SyntaxError {}

export const tooDeep = (what: string): TooDeepError =>
  new TooDeepError(`${what} is nested too deeply: at most ${MAX_LEVELS.toLocaleString('en-US')} levels are allowed`)

/** Whether this is V8's error for a stack that is used up. Any other `RangeError` is somebody's own. */
export function outOfStack(error: unknown): boolean {
  return attempt(() => error instanceof RangeError && error.message === 'Maximum call stack size exceeded', false)
}

/**
 * What `work` returns. It needs little stack, but a customer may call us with almost none left, and
 * then the error must be one that the caller of `work` knows.
 */
export function guarded<T>(what: string, work: () => T): T {
  try {
    return work()
  } catch (error) {
    throw outOfStack(error) ? new TooDeepError(`the stack ran out on ${what}`) : error
  }
}

const QUOTE = 0x22
const BACKSLASH = 0x5c

/** Whether a JSON text is nested too deeply. Brackets in its strings do not count. */
export function isTextTooDeep(text: string): boolean {
  // Each level takes two characters, so most texts need no look at all.
  if (text.length <= 2 * MAX_LEVELS) return false
  let levels = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code === QUOTE) {
      for (i++; i < text.length && text.charCodeAt(i) !== QUOTE; i++) if (text.charCodeAt(i) === BACKSLASH) i++
    } else if (code === 0x5b || code === 0x7b) {
      if (++levels > MAX_LEVELS) return true
    } else if (code === 0x5d || code === 0x7d) levels--
  }
  return false
}

const isHolder = (value: unknown): value is object => typeof value === 'object' && value !== null

/**
 * How many arrays and objects are inside each other in a value: 0 for a plain one, and `Infinity`
 * for more than the limit. A value that holds itself has as many as it has before it starts again.
 */
export function levelsOf(value: unknown): number {
  if (!isHolder(value)) return 0
  const enter = (holder: object) => {
    known.set(holder, 0)
    return { holder, items: (Array.isArray(holder) ? holder : Object.values(holder)) as readonly unknown[], next: 0, below: 0 }
  }
  // Each object is looked at once, wherever it stands: 0 as long as we are inside it.
  const known = new Map<object, number>()
  const open = [enter(value)]
  for (;;) {
    const top = open[open.length - 1]!
    if (top.next < top.items.length) {
      const item = top.items[top.next++]
      if (!isHolder(item)) continue
      const levels = known.get(item)
      if (levels !== undefined) top.below = Math.max(top.below, levels)
      else if (open.length === MAX_LEVELS) return Infinity
      else open.push(enter(item))
      continue
    }
    const levels = top.below + 1
    known.set(top.holder, levels)
    open.pop()
    const parent = open[open.length - 1]
    if (parent === undefined) return levels > MAX_LEVELS ? Infinity : levels
    parent.below = Math.max(parent.below, levels)
  }
}

/** Throws a `TooDeepError` with the name of the first field that makes its message too deep. `shown` writes the name. */
export function checkFields(fields: unknown, shown: (name: string) => string = pyRepr): void {
  for (const [name, field] of Object.entries(fields ?? {})) {
    if (levelsOf(field) + AROUND_A_FIELD > MAX_LEVELS) throw tooDeep(shown(name))
  }
}

/** The field that goes down the furthest, and how far. */
export function deepestField(fields: unknown): readonly [name: string, levels: number] {
  return Object.entries(fields ?? {})
    .map(([name, field]) => [name, levelsOf(field)] as const)
    .reduce((most, each) => (each[1] > most[1] ? each : most), ['', 0])
}

/** A function that calls itself, written so that `run` can do it: each `yield` is such a call and gives its result. */
export type Steps<T> = Generator<Steps<unknown>, T, unknown>

/** Runs it without taking stack for each level. */
export function run<T>(start: Steps<T>): T {
  const open: Steps<unknown>[] = [start]
  let result: unknown
  let failed = false
  while (open.length > 0) {
    const top = open[open.length - 1]!
    try {
      const step = failed ? top.throw(result) : top.next(result)
      failed = false
      if (step.done === true) open.pop()
      else open.push(step.value as Steps<unknown>)
      result = step.done === true ? step.value : undefined
    } catch (error) {
      open.pop()
      failed = true
      result = error
    }
  }
  if (failed) throw result
  return result as T
}
