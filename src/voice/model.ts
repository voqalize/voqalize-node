/** What a model connection gives to `VoiceCore`, whatever the model. */

/** One part of what the model wrote. */
export class ModelPart {
  /** `text` is spoken. `thought` is kept and never spoken. `call` runs a tool. `other` is kept. */
  readonly kind: 'text' | 'thought' | 'call' | 'other'
  /** The part as the model's own library gave it. It goes back to the model like this. */
  readonly raw: unknown
  /** The words, for `text`. */
  readonly text: string
  /** The function call, for `call`, as `callName` and `run` take it. */
  readonly call: unknown

  constructor(fields: {
    readonly kind: 'text' | 'thought' | 'call' | 'other'
    readonly raw: unknown
    readonly text?: string | undefined
    readonly call?: unknown
  }) {
    this.kind = fields.kind
    this.raw = fields.raw
    this.text = fields.text ?? ''
    this.call = fields.call ?? null
  }
}

/**
 * What one request to the model used, in tokens. Null means that the model did not say, which is
 * not the same as zero.
 */
export class ModelUsage {
  /** What the model read, with what came from its cache. */
  readonly input: number | null
  /** The part of `input` that came from its cache. */
  readonly cachedInput: number | null
  /** What it wrote to its cache. */
  readonly cacheWrite: number | null
  /** What it wrote: words and function calls, without its reasoning. */
  readonly output: number | null
  /** Its reasoning. */
  readonly reasoning: number | null

  constructor(
    fields: {
      readonly input?: number | null | undefined
      readonly cachedInput?: number | null | undefined
      readonly cacheWrite?: number | null | undefined
      readonly output?: number | null | undefined
      readonly reasoning?: number | null | undefined
    } = {},
  ) {
    this.input = count(fields.input)
    this.cachedInput = count(fields.cachedInput)
    this.cacheWrite = count(fields.cacheWrite)
    this.output = count(fields.output)
    this.reasoning = count(fields.reasoning)
  }

  /** The numbers under the names that `TurnStep.counts` uses, without those that are null. */
  counts(): Record<string, number> {
    const named: [string, number | null][] = [
      ['input_tokens', this.input],
      ['cached_input_tokens', this.cachedInput],
      ['cache_write_tokens', this.cacheWrite],
      ['output_tokens', this.output],
      ['reasoning_tokens', this.reasoning],
    ]
    return Object.fromEntries(named.filter((entry): entry is [string, number] => entry[1] !== null))
  }

  /** Both together, as a new value. */
  add(other: ModelUsage): ModelUsage {
    const sum = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0))
    return new ModelUsage({
      input: sum(this.input, other.input),
      cachedInput: sum(this.cachedInput, other.cachedInput),
      cacheWrite: sum(this.cacheWrite, other.cacheWrite),
      output: sum(this.output, other.output),
      reasoning: sum(this.reasoning, other.reasoning),
    })
  }
}

/** A log line above DEBUG shows the counts, so whatever else an API sends in the place of one is left out. */
const count = (given: unknown): number | null => (typeof given === 'number' ? given : null)

/** One step of the model's stream. */
export class ModelChunk {
  /** What came in this step. */
  readonly parts: readonly ModelPart[]
  /** The model has finished its answer. */
  readonly finished: boolean
  /** It finished because what it wrote made no sense, such as a broken function call. */
  readonly malformed: boolean
  /** What the whole request used so far, when this step says so. The last one counts. */
  readonly usage: ModelUsage | null

  constructor(
    fields: {
      readonly parts?: readonly ModelPart[] | undefined
      readonly finished?: boolean | undefined
      readonly malformed?: boolean | undefined
      readonly usage?: ModelUsage | null | undefined
    } = {},
  ) {
    this.parts = fields.parts ?? []
    this.finished = fields.finished ?? false
    this.malformed = fields.malformed ?? false
    this.usage = fields.usage ?? null
  }
}

/** Which tools the model may call, for `respondWith`. */
export class ToolChoice {
  /** The model chooses. */
  static readonly AUTO: ToolChoice = new ToolChoice({ mode: 'auto' })
  /** No tool: the model has to speak. */
  static readonly NONE: ToolChoice = new ToolChoice({ mode: 'none' })

  /** `only`: the model must call the tool called `name`. */
  readonly mode: 'auto' | 'none' | 'only'
  /** The tool it must call, for `only`. */
  readonly name: string | null

  constructor(
    fields: {
      readonly mode?: 'auto' | 'none' | 'only' | undefined
      readonly name?: string | null | undefined
    } = {},
  ) {
    this.mode = fields.mode ?? 'auto'
    this.name = fields.name ?? null
  }

  /** The model must call this tool and no other. */
  static only(name: string): ToolChoice {
    return new ToolChoice({ mode: 'only', name })
  }
}
