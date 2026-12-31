/** What Gemini streams, as the voice core reads it. */
import type { GenerateContentResponse, GenerateContentResponseUsageMetadata, Part } from '@google/genai'
import { ModelChunk, ModelPart, ModelUsage } from '../voice/model.ts'

/** The answer ended with nothing to run and nothing said, because what the model wrote did not parse. */
const MALFORMED: ReadonlySet<unknown> = new Set(['MALFORMED_FUNCTION_CALL', 'MALFORMED_RESPONSE'])

/**
 * A blocked prompt has no candidates, and a candidate may have no content: neither is an error, and nothing is
 * said. Each part goes back to the model as it came, its thought signature included.
 */
export function chunkOf({ candidates, usageMetadata }: GenerateContentResponse): ModelChunk {
  const all = candidates ?? []
  return new ModelChunk({
    parts: all.flatMap(({ content }) => (content?.parts ?? []).map(partOf)),
    finished: all.some(({ finishReason }) => finishReason != null),
    malformed: all.some(({ finishReason }) => MALFORMED.has(finishReason)),
    usage: usageOf(usageMetadata),
  })
}

function partOf(raw: Part): ModelPart {
  if (raw.functionCall) return new ModelPart({ kind: 'call', raw, call: raw.functionCall })
  if (raw.thought) return new ModelPart({ kind: 'thought', raw })
  if (raw.text) return new ModelPart({ kind: 'text', raw, text: raw.text })
  return new ModelPart({ kind: 'other', raw })
}

/** Gemini leaves out a count of zero, so once it has told the prompt's, a missing one is a zero. */
function usageOf(meta: GenerateContentResponseUsageMetadata | null | undefined): ModelUsage | null {
  if (meta == null) return null
  const missing = meta.promptTokenCount == null ? null : 0
  return new ModelUsage({
    input: meta.promptTokenCount,
    cachedInput: meta.cachedContentTokenCount || missing,
    output: meta.candidatesTokenCount,
    reasoning: meta.thoughtsTokenCount || missing,
  })
}
