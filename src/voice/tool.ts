import { pyRepr } from '../internal/py-repr.ts'
import { describe } from '../internal/turn.ts'
import type { Schema } from '../schema.ts'
import { ToolModel } from './tool-model.ts'

/**
 * How long a tool may take, in milliseconds, before a warning is logged. The caller is waiting for
 * the agent's next word while it runs. Nothing is stopped at the limit.
 */
export const TOOL_BUDGET_MS = 20

/** What `tool` takes. */
export interface ToolOptions<Input = unknown> {
  /** The name the model calls. */
  readonly name: string
  /** What the model reads to decide when to call it. */
  readonly description: string
  /** The schema of its input, an object. Leave it out for a tool that takes nothing. */
  readonly input?: Schema<unknown, Input> | undefined
  /**
   * The schema of what `run` returns, when the model should know it beforehand. Only Gemini is told.
   * The result is not checked against it.
   */
  readonly output?: Schema | undefined
  /**
   * Does the work and returns the result, now or as a promise. The model reads the result, or the
   * message of what you throw. Of a very large or deep result parts are left out: see `tool`. `turn.signal` aborts
   * when the caller talks over the turn.
   */
  readonly run: (input: Input, turn: { readonly signal: AbortSignal }) => unknown
  /**
   * True when the model must read the result before it finishes its answer, such as a balance or
   * what is in the cart. It then asks the model again at once, and the caller waits for it. By
   * default the model reads the result in the caller's next turn, which is right for actions and
   * for changes on screen.
   */
  readonly needsResultNow?: boolean | undefined
  /**
   * For Gemini only: the name of the one parameter that holds the input, `'args'` by default. Null
   * declares the fields of the input as the parameters themselves. OpenAI always gets the fields.
   */
  readonly param?: string | null | undefined
}

/** One thing the model can do, made by `tool`. List it in your brain's `tools`. */
export interface Tool {
  /** Says that this is a tool. */
  readonly type: 'tool'
  /** The name the model calls. */
  readonly name: string
  /** What the model reads about it. */
  readonly description: string
  /**
   * Its input as a JSON Schema, with every reference written out in place. Only a part that contains itself
   * keeps its references, to `$defs` at the top.
   */
  readonly parameters: Readonly<Record<string, unknown>>
  /** What it returns as a JSON Schema, for Gemini, or null when you gave no `output`. */
  readonly returns: Readonly<Record<string, unknown>> | null
  /** Whether the model must read the result before it finishes its answer. */
  readonly needsResultNow: boolean
  /** The name of the one parameter that holds the input on Gemini, or null for none. */
  readonly param: string | null
  /** The function you gave, without a check of its input. Use `call`. */
  readonly run: (input: never, turn: { readonly signal: AbortSignal }) => unknown
  /**
   * Checks the arguments against the schema and runs the tool. Rejects when they do not fit, with
   * a message that the model can read and correct.
   */
  call(args: Readonly<Record<string, unknown>>, turn: { readonly signal: AbortSignal }): Promise<unknown>
}

/**
 * Declares something your model can do.
 *
 * ```ts
 * show = tool({
 *   name: 'show', description: 'Put a section on screen.', input: Section,
 *   run: async ({ name }) => { this.session.dispatch(ShowSection({ name })); return 'shown' },
 * })
 * ```
 *
 * It runs while the caller waits, so return quickly: read memory, change the screen, or start slow
 * work with `session.background()` and return.
 *
 * Return only what the model needs. It reads the whole result again in every later request, which costs time and
 * money. `GeminiBrain` and `OpenAIBrain` leave out each list and object that comes after 1,000,000 values of one
 * result, and each one below 254 levels, the response around the result included. In its place the model reads that
 * it was left out: `[left out: nested too deeply]`. The log then has a warning with the name of the tool.
 * A flat list of plain values is told whole, however long it is. But all text together has at most 16,000,000
 * characters, and the places of an array that nobody filled count as values.
 *
 * The result must be finite: the brain reads an iterator to its end, and one without an end blocks the process.
 */
export function tool<Input = Record<string, never>>(options: ToolOptions<Input>): Tool {
  // TypeScript sees most of this. Plain JavaScript would only learn of it in a call, from the model's API.
  const { name, description, input, output, run, param = 'args', needsResultNow } = options
  const refuse = (reason: string): never => {
    throw new TypeError(`tool(${typeof name === 'string' ? pyRepr(name) : ''}): ${reason}`)
  }
  if (typeof name !== 'string') refuse(`the name must be a string, not ${describe(name)}`)
  if (!NAME.test(name)) refuse('no model takes this name: use 1 to 128 letters from a to z, digits, and _ - . :')
  if (typeof description !== 'string') refuse(`the description must be a string, not ${describe(description)}`)
  if (typeof run !== 'function') refuse(`run must be a function, not ${describe(run)}`)
  if (param !== null && (typeof param !== 'string' || param === '')) refuse('param must be a name, or null for none')
  return new ToolModel({
    name, description, param, run,
    needsResultNow: needsResultNow === true,
    input: input ?? null,
    output: output ?? null,
  })
}

/** What at least one of the two model APIs takes. */
const NAME = /^[A-Za-z0-9_.:-]{1,128}$/
