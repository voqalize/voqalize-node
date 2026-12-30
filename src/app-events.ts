import type { RTVIMessage } from './events.ts'
import { declared } from './internal/declared.ts'
import { log } from './internal/logger.ts'
import { pyRepr } from './internal/py-repr.ts'
import { AsyncSchemaError, objectSchema, pathOf, tooDeepField, unknownFields, validateNow, type JsonSchema } from './internal/standard-schema.ts'
import type { Schema } from './schema.ts'
import { RTVIType } from './wire/vocabulary.ts'

/** An event that the app sent, as `AppEvents.parse()` returns it. */
export interface AppEvent<Name extends string = string, Payload = unknown> {
  /** Its name. Switch on it: the type of `payload` follows. */
  readonly event: Name
  /** What the app sent with it, checked by your schema. */
  readonly payload: Payload
}

/** What `defineEvent` returns, for `AppEvents`. */
export interface EventDefinition<Name extends string = string, Payload = unknown> {
  /** Says that this is an event definition. */
  readonly type: 'eventDefinition'
  /** The name the app sends. */
  readonly event: Name
  /** The schema of what comes with it. */
  readonly schema: Schema<unknown, Payload>
}

/**
 * Declares an event that your app sends to the brain.
 *
 * ```ts
 * const QuantitySet = defineEvent('quantity_set', z.object({ item_id: z.string(), quantity: z.int() }))
 * ```
 *
 * The schema is an object. It is followed strictly: `'5'` is not 5, and a field it does not have
 * is refused.
 */
export function defineEvent<const Name extends string, Input, Output>(
  name: Name,
  schema: Schema<Input, Output>,
): EventDefinition<Name, Output> {
  if (typeof name !== 'string') throw new TypeError('defineEvent: the name must be a string')
  objectSchema(`defineEvent(${pyRepr(name)})`, schema, 'input')
  return declared({ type: 'eventDefinition', event: name, schema: schema as Schema<unknown, Output> })
}

type Known = Map<string, { readonly definition: EventDefinition; readonly input: JsonSchema }>
/** Outside the class, because a private field would make the types of two copies of the package strangers. */
const KNOWN = new WeakMap<object, Known>()
const knownTo = (events: object): Known => KNOWN.get(events)!

/**
 * The events your app can send, for `onRtvi`.
 *
 * ```ts
 * const EVENTS = new AppEvents(QuantitySet, RowRemoved)
 * const event = EVENTS.parse(msg)
 * if (event?.event === 'quantity_set') this.setQuantity(event.payload)
 * ```
 */
export class AppEvents<const Definitions extends readonly EventDefinition[] = readonly EventDefinition[]> {
  /** Throws when two of them have the same name. */
  constructor(...events: Definitions) {
    const known: Known = new Map()
    for (const definition of events) {
      if (definition?.type !== 'eventDefinition') throw new TypeError('AppEvents takes what defineEvent returned')
      const { event, schema } = definition
      if (known.has(event)) throw new RangeError(`two events answer to ${pyRepr(event)}: give each a name of its own`)
      known.set(event, { definition, input: objectSchema(`defineEvent(${pyRepr(event)})`, schema, 'input') })
    }
    KNOWN.set(this, known)
  }

  /**
   * The event in this message, or null when it is not one of these or does not fit its schema,
   * which is logged. Never throws.
   */
  parse(msg: RTVIMessage): {
    [I in keyof Definitions]: Definitions[I] extends EventDefinition<infer Name, infer Payload>
      ? AppEvent<Name, Payload>
      : never
  }[number] | null {
    if (msg.type !== RTVIType.UI_EVENT || !isObject(msg.data)) return null
    const name = msg.data['event']
    if (typeof name !== 'string') return null
    const known = knownTo(this).get(name)
    if (known === undefined) {
      log.warning(`no app event answers to ${pyRepr(name)}; the app knows an act this brain does not`)
      return null
    }
    const sent = msg.data['payload']
    const payload = isObject(sent) ? sent : {}
    // The page is not to blame for a schema that fails, and a page must never end a call.
    try {
      const unknown = unknownFields(payload, known.input)
      if (unknown.length > 0) return misfit(name, unknown, payload, 'there is no such field')
      const result = validateNow(known.definition.schema, payload)
      if (result.issues !== undefined) return misfit(name, result.issues.map(topField), payload, result.issues)
      return { event: name, payload: result.value } as never
    } catch (error) {
      const deep = tooDeepField(error, payload)
      const reason = deep !== null
        ? `${pyRepr(deep)} is nested too deeply`
        : error instanceof AsyncSchemaError ? error.message : 'its schema failed'
      log.error(`${pyRepr(name)} could not be checked: ${reason}`)
      log.debug(`${pyRepr(name)} could not be checked`, error)
      return null
    }
  }

  /** How many events there are. */
  get size(): number {
    return knownTo(this).size
  }

  /** The definitions, in the order you gave them. */
  *[Symbol.iterator](): IterableIterator<Definitions[number]> {
    for (const { definition } of knownTo(this).values()) yield definition
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Only the field at the top: below it, a key can be something the caller wrote. */
const topField = (issue: Parameters<typeof pathOf>[0]): string => pathOf({ path: issue.path?.slice(0, 1) })

/** Names the fields for everyone, and says what was in them at DEBUG only. */
function misfit(name: string, fields: readonly string[], payload: object, why: unknown): null {
  const named = [...new Set(fields)].filter((field) => field !== '').map(pyRepr)
  log.warning(`${pyRepr(name)} did not fit its schema${named.length === 0 ? '' : `: see ${named.join(', ')}`}`)
  log.debug(`${pyRepr(name)} did not fit its schema`, { why, payload })
  return null
}
