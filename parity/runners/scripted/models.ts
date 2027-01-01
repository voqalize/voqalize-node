/**
 * The scripted model clients of layer 5: what `client.models.generateContentStream` of `@google/genai`
 * and `client.responses.create` of `openai` do, with the answers that a script gives. One level below
 * the brain, as in Python's `contract_runner.py`.
 *
 * They leave a stream as the real packages do, which differ here (`model-http.test.ts` holds both to
 * the real ones):
 *
 * |                       | `@google/genai`                      | `openai`                               |
 * |---|---|---|
 * | aborted while it runs | the next read rejects (`AbortError`) | the iteration ends quietly             |
 * | left early            | the request goes on                  | the package aborts the request         |
 * | an error event        | is a chunk like any other            | the next read rejects with `APIError`  |
 *
 * So a brain must abort in `finally`, and must look at its signal after a stream ended.
 */
import { GenerateContentResponse, type GenerateContentConfig, type GenerateContentParameters } from '@google/genai'
import { APIError, APIUserAbortError } from 'openai'
import { JsonObject, stringifyJson, toPlain, type Json } from '../lossless.ts'
import type { Gates } from './brain.ts'

export type Engine = 'gemini' | 'openai'

// ─── Hops ─────────────────────────────────────────────────────────────────────

export interface Hop {
  readonly items: readonly JsonObject[]
  readonly finish: string
  readonly usage: JsonObject | null
}

const objects = (json: Json | undefined): JsonObject[] => {
  const items = json ?? []
  if (!Array.isArray(items) || !items.every((item) => item instanceof JsonObject)) throw new TypeError('expected a list of objects')
  return items
}

/** A list of items, or `{items, usage, finish}`. */
export function hopOf(json: Json): Hop {
  if (!(json instanceof JsonObject)) return { items: objects(json), finish: 'stop', usage: null }
  const usage = json.get('usage')
  return { items: objects(json.get('items')), finish: String(json.get('finish') ?? 'stop'), usage: usage instanceof JsonObject ? usage : null }
}

/** What a model does that may not call: it answers instead. */
export const withoutCalls = (hop: Hop): Hop => ({ ...hop, items: hop.items.filter((item) => !item.has('call')) })

/** What a script says about one stream. */
type Step<Event> = { readonly wait: string } | { readonly raise: string } | { readonly event: Event }

/** The requests of one brain, and whether anybody still pays for one. */
class Requests<Body> {
  readonly bodies: Body[] = []
  readonly #open = new Map<number, AbortSignal | undefined>()
  readonly #left = new Set<number>()
  readonly #hops: Hop[]

  constructor(hops: readonly Json[]) {
    this.#hops = hops.map(hopOf)
  }

  /** A script that runs out of hops gets empty answers. */
  begin(body: Body, signal: AbortSignal | undefined, mayCall: boolean): { hop: Hop; over: () => void } {
    this.leftOpen()
    this.bodies.push(body)
    const id = this.bodies.length
    this.#open.set(id, signal)
    const hop = this.#hops.shift() ?? { items: [], finish: 'stop', usage: null }
    return { hop: mayCall ? hop : withoutCalls(hop), over: () => void this.#open.delete(id) }
  }

  /**
   * The numbers of the requests that were neither read to their end nor aborted, now or when a later
   * one began: the model went on writing for nobody.
   */
  leftOpen(): number[] {
    for (const [id, signal] of this.#open) if (signal?.aborted !== true) this.#left.add(id)
    return [...this.#left]
  }
}

/** Waits for a gate, or rejects with what `aborted` makes once the signal aborts. */
function gateOr(gates: Gates, name: string, signal: AbortSignal | undefined, aborted: () => Error): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = (): void => reject(aborted())
    if (signal?.aborted === true) return stop()
    signal?.addEventListener('abort', stop, { once: true })
    void gates.wait(name).then(() => {
      signal?.removeEventListener('abort', stop)
      resolve()
    })
  })
}

// ─── Gemini ───────────────────────────────────────────────────────────────────

type GeminiPart = Record<string, unknown>

/** Gemini declares the tool's input as one parameter, `args`. */
function geminiArgs(item: JsonObject): unknown {
  const raw = item.get('raw_args')
  if (typeof raw === 'string') return JSON.parse(raw)
  const args = item.get('args')
  return args instanceof JsonObject && args.entries.length > 0 ? { args: toPlain(args) } : {}
}

function geminiParts(prefix: string, item: JsonObject): GeminiPart[] {
  let parts: GeminiPart[]
  if (item.has('say')) parts = (item.get('say') as string[]).filter((text) => text !== '').map((text) => ({ text }))
  else if (item.has('thought')) parts = [{ text: item.get('thought'), thought: true }]
  else {
    const name = String(item.get('call'))
    parts = [{ functionCall: { id: `${prefix}_${name}`, name, args: geminiArgs(item) } }]
  }
  const signature = item.get('signature')
  if (signature !== undefined && parts[0] !== undefined) parts[0]['thoughtSignature'] = signature
  return parts
}

const FINISH: Readonly<Record<string, string>> = { stop: 'STOP', malformed: 'MALFORMED_FUNCTION_CALL' }

/** The API leaves out a count of zero. */
function geminiUsage(usage: JsonObject): Record<string, number> {
  const names = { input: 'promptTokenCount', cached_input: 'cachedContentTokenCount', output: 'candidatesTokenCount', reasoning: 'thoughtsTokenCount' }
  const counts = toPlain(usage) as Record<string, number>
  return Object.fromEntries(Object.entries(names).filter(([ours]) => counts[ours]).map(([ours, theirs]) => [theirs, counts[ours]!]))
}

/** The bodies of the stream's events, as the API sends them. */
export function geminiEvents(hop: Hop): Step<object>[] {
  const steps: Step<object>[] = []
  const chunk = (parts: GeminiPart[], more: object = {}, usage: object = {}): void =>
    void steps.push({ event: { candidates: [{ content: { role: 'model', parts }, ...more }], ...usage } })
  for (const [i, item] of hop.items.entries()) {
    if (item.has('wait')) steps.push({ wait: String(item.get('wait')) })
    else if (item.has('raise')) steps.push({ raise: String(item.get('raise')) })
    else if (item.has('chunk')) chunk(objects(item.get('chunk')).flatMap((sub, j) => geminiParts(`call_${i}_${j}`, sub)))
    else for (const part of geminiParts(`call_${i}`, item)) chunk([part])
  }
  if (hop.finish === 'failed' || hop.finish === 'error') steps.push({ raise: 'stream broke' })
  else if (hop.finish !== 'none') {
    const usage = hop.usage === null ? {} : { usageMetadata: geminiUsage(hop.usage) }
    chunk([], { finishReason: FINISH[hop.finish] ?? hop.finish }, usage)
  }
  return steps
}

/** Fields of the config that never leave the package. */
const CLIENT_SIDE = ['abortSignal', 'automaticFunctionCalling', 'automaticContinuation']
/** A customer's data, where an empty value means something. */
const USER_DATA = new Set(['args', 'response', 'parametersJsonSchema', 'responseJsonSchema'])

/** Drops what is empty: some languages leave it out, and the API reads both alike. Not inside a customer's data. */
export function withoutEmpty(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutEmpty)
  if (typeof value !== 'object' || value === null) return value
  const kept = Object.entries(value).map(([key, v]) => [key, USER_DATA.has(key) ? v : withoutEmpty(v)] as const)
  return Object.fromEntries(kept.filter(([, v]) => !isEmpty(v)))
}
const isEmpty = (v: unknown): boolean =>
  v === null || v === '' || v === false || (typeof v === 'object' && Object.keys(v).length === 0)

/** The text of an instruction, whichever of its forms it has. */
function instructionText(given: unknown): string {
  if (typeof given === 'string') return given
  if (Array.isArray(given)) return given.map(instructionText).join('')
  if (typeof given !== 'object' || given === null) return ''
  return 'parts' in given ? instructionText(given.parts) : 'text' in given ? String(given.text ?? '') : ''
}

/** One request, normalized as CONTRACT.md, "Layer 5", says. */
export function geminiRequest({ model, contents, config = {} }: GenerateContentParameters): unknown {
  const json = JSON.parse(JSON.stringify({ contents, config })) as { contents: unknown; config: Record<string, unknown> }
  for (const key of CLIENT_SIDE) delete json.config[key]
  const { tools = [], systemInstruction, ...rest } = json.config
  const declarations = (tools as Record<string, unknown>[]).flatMap(({ functionDeclarations = [], ...other }) => [
    ...(functionDeclarations as unknown[]),
    ...(Object.keys(other).length > 0 ? [{ '(other tool)': other }] : []),
  ])
  return withoutEmpty({
    model, contents: json.contents, config: { systemInstruction: instructionText(systemInstruction), tools: declarations, ...rest },
  })
}

const abortError = (): Error => new DOMException('This operation was aborted', 'AbortError')

export class ScriptedGemini {
  readonly requests: Requests<unknown>
  readonly #gates: Gates
  /** What the brain takes for a `GoogleGenAI`. */
  readonly client: object

  constructor(hops: readonly Json[], gates: Gates) {
    this.requests = new Requests(hops)
    this.#gates = gates
    this.client = { vertexai: false, models: { generateContentStream: (params: GenerateContentParameters) => this.#stream(params) } }
  }

  async #stream(params: GenerateContentParameters): Promise<AsyncGenerator<GenerateContentResponse>> {
    const config: GenerateContentConfig = params.config ?? {}
    // Not data: the package itself would run it, behind the brain's back.
    if (config.tools?.some((tool) => 'callTool' in tool) === true && config.automaticFunctionCalling?.disable !== true) {
      throw new Error('automatic function calling must be off')
    }
    const signal = config.abortSignal
    if (signal?.aborted === true) throw abortError()
    const mayCall = config.toolConfig?.functionCallingConfig?.mode !== 'NONE'
    const { hop, over } = this.requests.begin(geminiRequest(params), signal, mayCall)
    const gates = this.#gates
    return (async function* () {
      for (const step of geminiEvents(hop)) {
        if (signal?.aborted === true) throw abortError()
        if ('wait' in step) await gateOr(gates, step.wait, signal, abortError)
        else if ('raise' in step) {
          over()
          throw new Error(step.raise)
        } else yield Object.assign(new GenerateContentResponse(), structuredClone(step.event), { sdkHttpResponse: { headers: {} } })
      }
      over()
    })()
  }
}

// ─── OpenAI ───────────────────────────────────────────────────────────────────

const count = (usage: JsonObject, name: string): number => Number((toPlain(usage) as Record<string, unknown>)[name] ?? 0)

/** The bodies of the stream's events, as the API sends them. */
export function openaiEvents(hop: Hop): Step<Record<string, unknown>>[] {
  const steps: Step<Record<string, unknown>>[] = []
  let sequence = 0
  const event = (body: Record<string, unknown>): void => void steps.push({ event: { ...body, sequence_number: sequence++ } })
  const response = (type: string, status: string, more: object = {}): void =>
    event({ type, response: { id: 'resp_1', object: 'response', status, output: [], ...more } })
  const done = (i: number, item: object): void =>
    event({ type: 'response.output_item.done', output_index: i, item: { ...item, status: 'completed' } })

  response('response.created', 'in_progress')
  for (const [i, item] of hop.items.entries()) {
    if (item.has('wait')) steps.push({ wait: String(item.get('wait')) })
    else if (item.has('raise')) steps.push({ raise: String(item.get('raise')) })
    else if (item.has('say')) {
      if (item.has('phase')) {
        const message = { type: 'message', id: `msg_${i}`, role: 'assistant', status: 'in_progress', content: [], phase: item.get('phase') }
        event({ type: 'response.output_item.added', output_index: i, item: message })
      }
      for (const delta of item.get('say') as string[]) {
        event({ type: 'response.output_text.delta', item_id: `msg_${i}`, output_index: i, content_index: 0, delta, logprobs: [] })
      }
    } else if (item.has('thought')) done(i, { type: 'reasoning', id: `rs_${i}`, summary: [], encrypted_content: item.get('thought') })
    else {
      const name = String(item.get('call'))
      const raw = item.get('raw_args')
      const args = typeof raw === 'string' ? raw : stringifyJson(item.get('args') ?? new JsonObject(), { sortKeys: true })
      done(i, { type: 'function_call', id: `fc_${i}`, call_id: `call_${i}_${name}`, name, arguments: args })
    }
  }
  if (hop.finish === 'failed') {
    response('response.failed', 'failed', { error: { code: 'server_error', message: 'The model is down — sorry' } })
  } else if (hop.finish === 'error') {
    event({ type: 'error', code: 'rate_limit_exceeded', message: 'Slow down — please', param: null })
  } else if (hop.finish !== 'none') {
    const { usage } = hop
    const incomplete = hop.finish === 'incomplete'
    response(incomplete ? 'response.incomplete' : 'response.completed', incomplete ? 'incomplete' : 'completed', usage === null ? {} : {
      usage: {
        input_tokens: count(usage, 'input'),
        input_tokens_details: { cached_tokens: count(usage, 'cached_input') },
        output_tokens: count(usage, 'output') + count(usage, 'reasoning'),
        output_tokens_details: { reasoning_tokens: count(usage, 'reasoning') },
        total_tokens: count(usage, 'input') + count(usage, 'output') + count(usage, 'reasoning'),
      },
    })
  }
  return steps
}

export class ScriptedOpenAI {
  readonly requests: Requests<unknown>
  readonly #gates: Gates
  /** What the brain takes for an `OpenAI`. */
  readonly client: object

  constructor(hops: readonly Json[], gates: Gates) {
    this.requests = new Requests(hops)
    this.#gates = gates
    this.client = {
      responses: { create: (body: Record<string, unknown>, options?: { signal?: AbortSignal | null }) => this.#create(body, options?.signal ?? undefined) },
    }
  }

  async #create(body: Record<string, unknown>, signal: AbortSignal | undefined): Promise<object> {
    if (signal?.aborted === true) throw new APIUserAbortError()
    // As it leaves the package: the brain goes on editing its history.
    const { hop, over } = this.requests.begin(JSON.parse(JSON.stringify(body)), signal, body['tool_choice'] !== 'none')
    const gates = this.#gates
    const controller = new AbortController()
    const quiet = new Error('aborted')
    async function* events(): AsyncGenerator<unknown, void, void> {
      let isWhole = false
      try {
        for (const step of openaiEvents(hop)) {
          if (signal?.aborted === true) return
          if ('wait' in step) await gateOr(gates, step.wait, signal, () => quiet)
          else if ('raise' in step) throw new Error(step.raise)
          else if (step.event['type'] === 'error') throw new APIError(undefined, step.event, undefined, new Headers())
          else yield structuredClone(step.event)
        }
        isWhole = true
      } catch (error) {
        if (error !== quiet) throw error
      } finally {
        over() // left early as well: the package aborts its request
        // Not after a whole answer. The brain tells an aborted connection by that.
        if (!isWhole) controller.abort()
      }
    }
    let read = false
    return {
      controller,
      [Symbol.asyncIterator]: () => {
        if (read) throw new Error('Cannot iterate over a consumed stream, use `.tee()` to split the stream.')
        read = true
        return events()
      },
    }
  }
}
