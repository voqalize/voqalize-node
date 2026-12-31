/** A tool as Gemini is told of it: what Python's google-genai makes of a method with one pydantic parameter. */
import type { FunctionDeclaration } from '@google/genai'
import { detailsOf } from '../voice/internals.ts'
import type { Tool } from '../voice/tool.ts'

export function declarationOf(tool: Tool): FunctionDeclaration {
  const { name, description, param, returns } = tool
  const { title, hasInput } = detailsOf(tool)
  // Nothing of the result either: google-genai speaks of it only beside parameters.
  if (!hasInput) return { name, description }
  return {
    name,
    description,
    parametersJsonSchema: param === null ? tool.parameters : wrapped(tool.parameters, param, title),
    ...(returns !== null && { responseJsonSchema: returns }),
  }
}

/** The input as the one property `param`. Its `$defs` go to the top, where its references look for them. */
function wrapped({ $defs, ...input }: Tool['parameters'], param: string, title: string | null): object {
  return {
    type: 'object',
    properties: { [param]: { ...input, ...(title !== null && { title }) } },
    ...($defs !== undefined && { $defs }),
    required: [param],
  }
}
