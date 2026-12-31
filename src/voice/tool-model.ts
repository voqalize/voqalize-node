/** The object behind the interface of `tool.ts`. `tool` checks its options, then makes one. */
import { log } from '../internal/logger.ts'
import { handled } from '../internal/promises.ts'
import { isA } from '../internal/safe-text.ts'
import type { Schema } from '../schema.ts'
import type { ToolDetails } from './internals.ts'
import { AsyncSchemaError, checkArguments, parametersOf, returnsOf } from './tool-schema.ts'
import type { Tool } from './tool.ts'

export class ToolModel implements Tool, Pick<ToolDetails, 'title'> {
  readonly type = 'tool'
  readonly name: string
  readonly description: string
  readonly parameters: Readonly<Record<string, unknown>>
  readonly returns: Readonly<Record<string, unknown>> | null
  readonly needsResultNow: boolean
  readonly param: string | null
  readonly run: (input: never, turn: { readonly signal: AbortSignal }) => unknown
  /** The schema that `call` checks with. Null for a tool that takes nothing. */
  readonly input: Schema | null
  /** The input schema's name for itself. */
  readonly title: string | null

  constructor(fields: {
    readonly name: string
    readonly description: string
    readonly needsResultNow: boolean
    readonly param: string | null
    readonly run: (input: never, turn: { readonly signal: AbortSignal }) => unknown
    readonly input: Schema | null
    readonly output: Schema | null
  }) {
    const { name, input, output } = fields
    const what = `tool('${name}')`
    this.name = name
    this.description = fields.description
    this.needsResultNow = fields.needsResultNow
    this.param = fields.param
    this.run = fields.run
    this.input = input
    const { parameters, title } = input === null
      ? { parameters: { type: 'object', properties: {}, additionalProperties: false }, title: null }
      : parametersOf(what, input)
    this.parameters = parameters
    this.title = title
    this.returns = output === null ? null : returnsOf(what, output)
  }

  call(args: Readonly<Record<string, unknown>>, turn: { readonly signal: AbortSignal }): Promise<unknown> {
    return handled(this.#call(args, turn))
  }

  async #call(args: Readonly<Record<string, unknown>>, turn: { readonly signal: AbortSignal }): Promise<unknown> {
    if (this.input === null) return this.run({} as never, turn)
    let input: unknown
    try {
      input = checkArguments(this.input, args)
    } catch (error) {
      // The model cannot mend this one, so the developer must see it.
      if (isA(error, AsyncSchemaError)) log.error(`tool ${this.name} cannot be called: ${error.message}`)
      throw error
    }
    return this.run(input as never, turn)
  }
}
