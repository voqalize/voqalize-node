import { notImplemented } from '../internal/not-implemented.ts'
import type { Schema } from '../schema.ts'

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
   * Does the work and returns the result, now or as a promise. The model reads the result, or the
   * message of what you throw. `turn.signal` aborts when the caller talks over the turn.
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
  /** Its input as a JSON Schema, with every reference written out in place. */
  readonly parameters: Readonly<Record<string, unknown>>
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
 */
export function tool<Input = Record<string, never>>(_options: ToolOptions<Input>): Tool {
  return notImplemented('tool', 2)
}
