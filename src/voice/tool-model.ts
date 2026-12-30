/** The object behind the interface of `tool.ts`. `tool` checks its options, then makes one. */
import { notImplemented } from '../internal/not-implemented.ts'
import type { Schema } from '../schema.ts'
import type { Tool } from './tool.ts'

export class ToolModel implements Tool {
  readonly type = 'tool'
  readonly name: string
  readonly description: string
  readonly needsResultNow: boolean
  readonly param: string | null
  readonly run: (input: never, turn: { readonly signal: AbortSignal }) => unknown
  /** The schema that `call` checks with. Null for a tool that takes nothing. */
  readonly input: Schema | null

  constructor(fields: {
    readonly name: string
    readonly description: string
    readonly needsResultNow: boolean
    readonly param: string | null
    readonly run: (input: never, turn: { readonly signal: AbortSignal }) => unknown
    readonly input: Schema | null
  }) {
    this.name = fields.name
    this.description = fields.description
    this.needsResultNow = fields.needsResultNow
    this.param = fields.param
    this.run = fields.run
    this.input = fields.input
  }

  get parameters(): Readonly<Record<string, unknown>> {
    return notImplemented('Tool.parameters', 2)
  }

  call(
    _args: Readonly<Record<string, unknown>>,
    _turn: { readonly signal: AbortSignal },
  ): Promise<unknown> {
    return notImplemented('Tool.call', 2)
  }
}
