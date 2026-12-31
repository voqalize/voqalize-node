/**
 * One function call: its arguments, its result, and the texts of what goes wrong. The model reads those texts, so
 * they are the ones of Python's google-genai (`_extra_utils.invoke_function_from_dict_args_async`).
 */
import { pyRepr, pyReprValue, pyStr } from '../internal/py-repr.ts'
import { attempt, errorMessage, isA, isPlain } from '../internal/safe-text.ts'
import type { Schema } from '../schema.ts'
import { detailsOf } from '../voice/internals.ts'
import { checkArguments } from '../voice/tool-schema.ts'
import { fieldsOf, functionText, textOf, Walk } from '../voice/tool-result.ts'
import type { Tool } from '../voice/tool.ts'

type Args = Readonly<Record<string, unknown>>

/** Runs the tool with what the model sent. `owner` is the class of the brain, which one of the texts names. */
export async function callTool(tool: Tool, args: Args, signal: AbortSignal, owner: string): Promise<unknown> {
  const { name, param } = tool
  if (!detailsOf(tool).hasInput) return attemptCall(tool, {}, args, signal, '{}')
  if (param === null) return attemptCall(tool, args, args, signal, null)
  if (!Object.hasOwn(args, param)) {
    const method = owner === '' ? name : `${owner}.${name}`
    throw new TypeError(invokeText(name, '{}', args, `${method}() missing 1 required positional argument: ${pyRepr(param)}`))
  }
  const input = args[param]
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new TypeError(`${parseText(tool, input)}.`)
  }
  return attemptCall(tool, input as Args, args, signal, null)
}

async function attemptCall(tool: Tool, input: Args, args: Args, signal: AbortSignal, converted: string | null): Promise<unknown> {
  try {
    return await tool.call(input, { signal })
  } catch (error) {
    const { param } = tool
    const read = converted === null ? readAgain(tool, input) : null
    let text: string
    if (read !== null && 'refused' in read && param !== null) text = `${parseText(tool, input)}, due to error ${errorMessage(error)}`
    else {
      const value = read !== null && 'value' in read ? read.value : input
      const shown = converted ?? (param === null ? shownAs(value, null) : `{${pyRepr(param)}: ${shownAs(value, tool)}}`)
      text = invokeText(tool.name, shown, args, errorMessage(error))
    }
    // With the name of the error for the log, and the error itself for its stack at DEBUG.
    throw Object.assign(new Error(text, { cause: error }), { name: attempt(() => (isA(error, Error) ? error.name : 'Error'), 'Error') })
  }
}

/**
 * Whether it was the schema that refused the arguments, or else what the tool was given. The error does not tell:
 * a tool may throw one that reads just like the schema's.
 */
function readAgain(tool: Tool, input: Args): { value: unknown } | { refused: true } {
  const { input: schema } = tool as Partial<{ input: Schema }>
  if (schema == null) return { value: input }
  try {
    return { value: checkArguments(schema, input) }
  } catch {
    return { refused: true }
  }
}

const invokeText = (name: string, converted: string, args: Args, reason: string): string =>
  `Failed to invoke function ${name} with converted arguments ${converted} from model returned function call argument ${shownAs(args, null)} because of error ${reason}`

/** JavaScript has no class for an input: the title that its schema gives itself is the nearest thing. */
const parseText = (tool: Tool, value: unknown): string =>
  `Failed to parse parameter ${tool.param} for function ${tool.name} from function call part because function call argument value ${attempt(() => pyStr(value), TOO_DEEP)} is not compatible with parameter annotation <class ${pyRepr(detailsOf(tool).title ?? 'object')}>`

const TOO_DEEP = '...'

/** A value as Python prints it; with the tool, as pydantic prints an input that has a title. */
function shownAs(value: unknown, tool: Tool | null): string {
  return attempt(() => {
    const title = tool === null ? null : detailsOf(tool).title
    if (title === null || typeof value !== 'object' || value === null) return pyReprValue(value)
    const fields = Object.entries(value).filter(([, each]) => each !== undefined)
    return `${title}(${fields.map(([key, each]) => `${key}=${pyReprValue(each)}`).join(', ')})`
  }, TOO_DEEP) // no stack left, or a circle that the schema made
}

/**
 * A copy of the result, with what JSON shows of it: the tool may change its own object later, and what the model was
 * told must stay (approved difference A4). What JSON cannot show becomes the nearest thing that it has: a `Map` an
 * object, a `Set` and what else can be gone through a list, bytes their text, an `Error` its message, a `bigint` its digits, what shows
 * no fields its text. `JSON.stringify` writes `{}` for most of these, and the model would read that there is nothing.
 * It stays in the conversation, so nothing that no request can hold may come out: half an emoji becomes U+FFFD, and a
 * sentence stands for what `Walk` leaves out, such as an object inside itself. The rest stays (D6). `walk` then knows
 * what was left out.
 */
export function sendable(result: unknown, walk = copyWalk()): unknown {
  if (result === undefined) return result
  if (typeof result === 'function') return functionText(result)
  const copy = copyOf(result, '', walk)
  return copy === undefined ? textOf(result) : copy
}

/** The response around the result is one level. */
export const copyWalk = (): Walk<unknown> => new Walk<unknown>((text) => text, 1)

/** Undefined for what JSON leaves out. A number stays as it is, also one that JSON writes in another way. */
const copyOf = (given: unknown, key: string, walk: Walk<unknown>): unknown => walk.value(given, () => {
  // As on OpenAI (owner), and not the list of numbers that `toJSON` of a Buffer gives.
  if (given instanceof ArrayBuffer || given instanceof Uint8Array) return walk.bytes(given)
  const own = given !== null && typeof given === 'object' ? (given as { toJSON?: unknown }).toJSON : undefined
  const value: unknown = typeof own === 'function' ? own.call(given, key) : given
  if (typeof value === 'string') return walk.text(value)
  if (typeof value === 'bigint') return walk.text(String(value))
  if (typeof value === 'function' || typeof value === 'symbol') return undefined
  if (typeof value !== 'object' || value === null) return value
  if (value instanceof Number || value instanceof Boolean) return value.valueOf()
  if (value instanceof String) return walk.text(textOf(value))
  if (isA(value, Error)) return walk.text(errorMessage(value))
  return walk.into(value, () => copyInside(value, walk))
})

function copyInside(value: object, walk: Walk<unknown>): unknown {
  const object = (entries: Iterable<readonly [unknown, unknown]>): object => {
    const fields = walk.fields(lastOfEach(entries), (name) => name, (item, name) => copyOf(item, name, walk))
    return Object.fromEntries(fields.filter(([, copy]) => copy !== undefined))
  }
  if (value instanceof Map) return object(value)
  if (typeof (value as Partial<Iterable<unknown>>)[Symbol.iterator] === 'function') {
    return walk.list(value as Iterable<unknown>, (item, i) => copyOf(item, String(i), walk) ?? null)
  }
  return Object.keys(value).length === 0 && !isPlain(value) ? walk.text(textOf(value)) : object(fieldsOf(value))
}

/** The name of a field, for a key of a `Map`. Python writes a number as `1e-05`, and has no text for `NaN` here. */
const keyText = (key: unknown): string => (Number.isFinite(key) ? pyStr(key) : textOf(key))

/** Of two names that become one the last field stays, so the other one is not told at all. */
function* lastOfEach(entries: Iterable<readonly [unknown, unknown]>): Generator<[string, unknown], void, void> {
  const named = new Map<string, unknown>()
  try {
    for (const [key, item] of entries) named.set(keyText(key), item)
  } finally {
    // An iterator of the developer's may throw. What it gave before stays, and then the error goes on.
    yield* named
  }
}
