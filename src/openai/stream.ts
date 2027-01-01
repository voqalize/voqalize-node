/** The events of the Responses API, as the voice core reads them. */
import type { OpenAI } from 'openai'
import { pyReprValue, pyStr } from '../internal/py-repr.ts'
import { attempt } from '../internal/safe-text.ts'
import { ModelChunk, ModelPart, ModelUsage } from '../voice/model.ts'
import { classOf, packageError } from '../voice/package-error.ts'
import type { SpokenResponse } from './response.ts'
import type { CallPart, ReasoningPart } from './turn.ts'

type Json = Readonly<Record<string, unknown>>

/**
 * What to pass on, now that this event of a response has come. Nothing for an event that says nothing to us, as one
 * that is newer than this SDK. Throws for a failure.
 */
export function chunksOf(event: Json, response: SpokenResponse): ModelChunk[] {
  const index = (event['output_index'] as number | null | undefined) ?? 0
  switch (event['type']) {
    case 'response.output_item.added': {
      const item = event['item'] as Json
      if (item['type'] === 'message') response.opened(index, (item['phase'] as string | null | undefined) ?? null)
      return []
    }
    case 'response.output_text.delta':
    case 'response.refusal.delta':
      return response.text(index, (event['delta'] as string | null | undefined) ?? '')
    case 'response.output_item.done': {
      const chunk = itemChunk(event['item'] as Json)
      return chunk === null ? [] : response.other(chunk)
    }
    case 'response.completed':
    case 'response.incomplete':
      return [...response.ended(), new ModelChunk({ finished: true, usage: usageOf((event['response'] as Json)['usage'] as Usage) })]
    case 'response.failed':
      throw responseError((event['response'] as Json)['error'])
    case 'error':
      throw streamError(event)
    default:
      return []
  }
}

/** Whether the answer ends with this event. */
export const isFinal = ({ type }: Json): boolean => type === 'response.completed' || type === 'response.incomplete'

function itemChunk(item: Json): ModelChunk | null {
  if (item['type'] === 'function_call') {
    const { call_id = null, name = null, arguments: args = null } = item as Partial<CallPart>
    const call: CallPart = { type: 'function_call', call_id, name, arguments: args }
    return new ModelChunk({ parts: [new ModelPart({ kind: 'call', raw: call, call })] })
  }
  if (item['type'] === 'reasoning') return new ModelChunk({ parts: [new ModelPart({ kind: 'thought', raw: reasoningOf(item) })] })
  return null
}

/** A reasoning item to send back: as it came, without its status and without the fields that are null. */
function reasoningOf({ status: _, ...item }: Json): ReasoningPart {
  const kept = withoutNulls(item)
  for (const field of ['summary', 'content']) {
    const pieces = kept[field]
    if (Array.isArray(pieces)) kept[field] = pieces.map((piece: Json) => withoutNulls(piece))
  }
  return kept as ReasoningPart
}

const withoutNulls = (of: Json): Record<string, unknown> => Object.fromEntries(Object.entries(of).filter(([, value]) => value !== null))

type Count = number | null | undefined
type Usage = {
  input_tokens?: Count
  input_tokens_details?: { cached_tokens?: Count; cache_write_tokens?: Count } | null
  output_tokens?: Count
  output_tokens_details?: { reasoning_tokens?: Count } | null
} | null | undefined

/** OpenAI counts the reasoning in the output as well; here they are apart. */
export function usageOf(usage: Usage): ModelUsage | null {
  if (usage == null) return null
  const reasoning = usage.output_tokens_details?.reasoning_tokens
  return new ModelUsage({
    input: usage.input_tokens,
    cachedInput: usage.input_tokens_details?.cached_tokens,
    cacheWrite: usage.input_tokens_details?.cache_write_tokens,
    output: typeof usage.output_tokens !== 'number' ? null : usage.output_tokens - (typeof reasoning === 'number' ? reasoning : 0),
    reasoning,
  })
}

// ─── What goes wrong ──────────────────────────────────────────────────────────

/** The API says that the answer failed. The text is Python's and may quote the caller: `requestError` keeps it at DEBUG. */
export class AnswerError extends Error {
  readonly what: string
  readonly code: unknown
  constructor(message: string, what: string, code: unknown) {
    super(message)
    this.what = what
    this.code = code
  }
}

const responseError = (error: unknown): Error =>
  new AnswerError(`OpenAI response failed: ${asPython(error, RESPONSE_ERROR)}`, 'the response of OpenAI', (error as Json | null | undefined)?.['code'])

const streamError = (event: Json): Error =>
  new AnswerError(`OpenAI stream error: ${pyStr(event['message'])}`, 'the stream of OpenAI', event['code'])

/** A class of Python's `openai`: the fields that it prints, and the class of those that have one. */
interface Shape { readonly name: string; readonly fields: Readonly<Record<string, Shape | null>> }
const STEER: Shape = { name: 'MisalignmentSteer', fields: { message: null } }
const MISALIGNMENT: Shape = { name: 'Misalignment', fields: { detailed_explanation: null, error_type: null, review_target: null, steer: STEER } }
const RESPONSE_ERROR: Shape = { name: 'ResponseError', fields: { code: null, message: null, misalignment: MISALIGNMENT, param: null, type: null } }

/** `str()` of an object of the package in Python: `ResponseError(code='server_error', …)`. */
function asPython(value: unknown, shape: Shape): string {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return pyStr(value)
  const known = Object.entries(shape.fields).map(([field, inner]): string => {
    const held = (value as Json)[field]
    return `${field}=${inner !== null && typeof held === 'object' ? asPython(held, inner) : pyReprValue(held)}`
  })
  const more = Object.entries(value).filter(([field]) => !Object.hasOwn(shape.fields, field))
  return `${shape.name}(${[...known, ...more.map(([field, held]) => `${field}=${pyReprValue(held)}`)].join(', ')})`
}

/** No event came for as long as the client's timeout. */
export class QuietError extends Error {
  override readonly name = 'QuietError'
  constructor() { super('the answer stood still for longer than the timeout of the client') }
}

/** The connection broke, and the package did not say so. */
export class BrokenError extends Error {
  override readonly name = 'APIConnectionError'
}

/**
 * What went wrong with a request or its answer, as an error that may be logged at ERROR: its name, its status and its
 * code. The package throws an `error` event as an error of its own.
 */
export function requestError(thrown: unknown, client: OpenAI): Error {
  const event = attempt(() => (thrown as { error?: Json | null }).error, null)
  const isEvent = attempt(() => event?.['type'] === 'error' && (thrown as { status?: unknown }).status === undefined, false)
  const error = isEvent ? streamError(event!) : thrown
  return packageError(error, {
    provider: 'OpenAI',
    key: attempt((): unknown => client.apiKey, undefined),
    // The turn was not cut, so it was the package that stopped.
    timedOut: error instanceof QuietError || classOf(error) === 'APIConnectionTimeoutError',
    what: error instanceof AnswerError ? error.what : undefined,
  })
}
