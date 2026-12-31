/** The settings of a turn's requests, and the body of one. */
import { pyRepr } from '../internal/py-repr.ts'
import { detailsOf, toolsByName } from '../voice/internals.ts'
import type { ToolChoice } from '../voice/model.ts'
import type { Tool } from '../voice/tool.ts'
import { inputOf, type OpenAITurn } from './turn.ts'

export interface TurnRequest {
  /** Every tool, also two with one name: the API is told of both. */
  readonly declared: readonly ReturnType<typeof declarationOf>[]
  /** The tools by name. Of two with the same name the last one runs. */
  readonly tools: ReadonlyMap<string, Tool>
  readonly choice: ToolChoice
}

/** What the API is told about a tool. */
function declarationOf(tool: Tool) {
  const { name, description, parameters } = tool
  return { type: 'function', name, description, parameters, strict: false } as const
}

/** Throws for what is no tool, and for a tool that cannot be declared. */
export function requestFor(tools: readonly Tool[], choice: ToolChoice): TurnRequest {
  const byName = toolsByName(tools)
  for (const tool of tools) {
    // Python fails here too, with a RecursionError: a schema without references would have no end.
    if (detailsOf(tool).containsItself) {
      throw new TypeError(
        `tool(${pyRepr(tool.name)}): its input contains itself, which OpenAIBrain cannot declare. Give it a limited depth, or take the nested part as text`,
      )
    }
  }
  return { declared: tools.map(declarationOf), tools: byName, choice }
}

const choiceOf = ({ mode, name }: ToolChoice): unknown =>
  mode === 'only' ? { type: 'function', name } : mode === 'none' ? 'none' : 'auto'

export interface Settings {
  readonly model: string
  readonly instructions: string
  readonly reasoning: string | null
  readonly options: Readonly<Record<string, unknown>>
}

/** The body of one request. It holds nothing that is edited later. */
export function bodyOf(settings: Settings, turns: readonly OpenAITurn[], { declared, choice }: TurnRequest) {
  const { model, instructions, reasoning, options } = settings
  return {
    model,
    instructions,
    input: inputOf(turns),
    stream: true,
    // The conversation stays here. OpenAI could not be told that the caller heard only half of a sentence.
    store: false,
    ...options,
    ...(declared.length > 0 && { tools: declared, tool_choice: choiceOf(choice) }),
    // OpenAI does not keep the reasoning either, so it has to come back to us, encrypted, to be sent again.
    ...(reasoning !== null && { reasoning: { effort: reasoning }, include: ['reasoning.encrypted_content'] }),
  }
}
