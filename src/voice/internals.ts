/** The inside of `VoiceCore` and of `tool()` for our own adapters, the tests and the bench. No `index.ts` exports it. */
import type { Clock } from '../internal/clock.ts'
import { describe } from '../internal/turn.ts'
import { stateOf } from './state.ts'
import type { Tool } from './tool.ts'

/** The conversation of a `VoiceCore`, message by message. It is the live list: do not keep or change it. */
export const historyOf = (brain: object): readonly unknown[] => stateOf(brain).history

/** Adds a message in the model's own type at the end, for what `appendNote` cannot say. */
export function appendMessage(brain: object, message: unknown): void {
  stateOf(brain).history.push(message)
}

/** Sets the clock that times the brain's steps, from its next turn on. */
export function setVoiceClock(brain: object, clock: Clock): void {
  stateOf(brain).clock = clock
}

/** What `Tool` does not say in public, and Gemini is told. */
export interface ToolDetails {
  /** The `title` that the input schema gives itself. `Tool.parameters` is without it, as in Python. */
  readonly title: string | null
  /** False for a tool that takes nothing: Gemini is then told of no parameters at all. */
  readonly hasInput: boolean
  /**
   * True when the input schema contains itself. `Tool.parameters` then has `$defs`, which must stand at the top
   * of what is sent, also when `param` puts an object around the rest. Python's OpenAI brain fails on such a
   * tool in `_turn_request`, so on every turn that lists it, before any request.
   */
  readonly containsItself: boolean
}

/** By its fields and not by its class: the tool may come from another copy of this package. */
export function detailsOf(tool: Tool): ToolDetails {
  const { title = null, input } = tool as Partial<{ title: string | null; input: unknown }>
  return { title, hasInput: input !== null, containsItself: Object.hasOwn(tool.parameters, '$defs') }
}

/**
 * The tools by name, for `turnRequest` and `requestTools`. Of two with the same name the last one runs, as in
 * Python. Throws a `TypeError` for what is no tool, such as a method that was never given to `tool()`.
 */
export function toolsByName(tools: readonly Tool[]): ReadonlyMap<string, Tool> {
  for (const each of tools as readonly unknown[]) {
    if ((each as Partial<Tool> | null | undefined)?.type !== 'tool') {
      throw new TypeError(`tools must hold what tool() returns, not ${describe(each)}`)
    }
  }
  return new Map(tools.map((tool) => [tool.name, tool]))
}
