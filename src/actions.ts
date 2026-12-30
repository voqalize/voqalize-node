import { notImplemented } from './internal/not-implemented.ts'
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
 * object, and a field it does not have is refused.
 */
export function defineAction<const Name extends string, Input, Output>(
  _name: Name,
  _schema: Schema<Input, Output>,
): ActionDefinition<Name, Input> {
  return notImplemented('defineAction', 1)
}
