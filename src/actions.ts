import { declared } from './internal/declared.ts'
import { checkFields } from './internal/depth.ts'
import { complete, depthReason, objectSchema, pathOf, unknownFields, validateNow, type JsonSchema } from './internal/standard-schema.ts'
import { pyRepr } from './internal/py-repr.ts'
import { MalformedFrameError } from './wire/errors.ts'
import type { Schema } from './schema.ts'

/** Something for the app to do on screen, ready for `session.dispatch()`. */
export interface ActionValue {
  /** Says that this is an action. */
  readonly type: 'action'
  /** The name the app receives. */
  readonly command: string
  /** What the app receives with it: every field of the action, and null for one you left out. */
  readonly payload: Readonly<Record<string, unknown>>
}

/** What `defineAction` returns: call it with the fields to make an action. */
export interface ActionDefinition<Name extends string = string, Fields = never> {
  /** Checks the fields and makes the action. Throws when they do not fit the schema. */
  (fields: Fields): ActionValue
  /** The name the app receives. */
  readonly command: Name
  /** The schema of the fields. */
  readonly schema: Schema
}

/**
 * Declares something your app can do on screen.
 *
 * ```ts
 * const ShowResults = defineAction('show_results', z.object({ rows: z.array(Row) }))
 * session.dispatch(ShowResults({ rows }))
 * ```
 *
 * The app receives every field you declared, with null for one you left out. The schema is an
 * object, and a field it does not have is refused. So is one that is nested so deeply that the message
 * with it would have more than 2,000 arrays and objects inside each other.
 */
export function defineAction<const Name extends string, Input, Output>(
  name: Name,
  schema: Schema<Input, Output>,
): ActionDefinition<Name, Input> {
  if (typeof name !== 'string') throw new TypeError('defineAction: the name must be a string')
  const what = `defineAction(${pyRepr(name)})`
  // Read now, so that a schema that cannot work fails when the program starts, not in a call.
  const output = objectSchema(what, schema, 'output')
  const input = inputSchema(what, schema as Schema) ?? output
  const make = (fields: Input): ActionValue => {
    const [unknown] = typeof fields === 'object' && fields !== null ? unknownFields(fields, input) : []
    // Many libraries drop an unknown field without a word, and it would never reach the screen.
    if (unknown !== undefined) throw new TypeError(`${name}: there is no field ${pyRepr(unknown)}`)
    const result = validateNow(schema as Schema<unknown, Output>, fields)
    if (result.issues !== undefined) {
      const reasons = result.issues.map((issue) => [pathOf(issue), issue.message].filter((part) => part !== '').join(': '))
      throw new TypeError(`${name}: ${reasons.join('; ')}`)
    }
    try {
      const payload = complete(result.value, output, output) as Record<string, unknown>
      return { type: 'action', command: name, payload }
    } catch (error) {
      if (error instanceof TypeError) error.message = `${name}: ${error.message}`
      throw error
    }
  }
  const define = (fields: Input): ActionValue => {
    try {
      // Before the schema sees them: it may use up the stack, or throw away what is too deep.
      checkFields(fields)
      return make(fields)
    } catch (error) {
      const deep = depthReason(error, fields)
      if (deep === null) throw error
      throw new MalformedFrameError(`${name}: ${deep}`)
    }
  }
  return declared(Object.assign(define, { command: name, schema: schema as Schema }))
}

/** Null when the fields that are written cannot be JSON, such as a `Date` that the schema makes into text. */
function inputSchema(what: string, schema: Schema<unknown, unknown>): JsonSchema | null {
  try {
    return objectSchema(what, schema, 'input')
  } catch {
    return null
  }
}
