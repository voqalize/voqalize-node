import type { RTVIMessage } from './events.ts'
import { declared } from './internal/declared.ts'
import { checkFields } from './internal/depth.ts'
import { log } from './internal/logger.ts'
import { pyRepr } from './internal/py-repr.ts'
import { badNumber, reasonAt } from './internal/refusals.ts'
import { isA } from './internal/safe-text.ts'
import { AsyncSchemaError, depthReason, isDeclared, objectSchema, type pathOf, unknownFields, validateNow, type JsonSchema } from './internal/standard-schema.ts'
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
 *
 * Send long ids as text, not as numbers. JavaScript holds whole numbers exactly only up to 2^53, so a
 * longer one would arrive as the id of something else. An event with one is dropped, also where the
 * schema takes anything (`z.unknown()`) or text as well (`string | number`). Only a field for decimals
 * (`z.number()`) takes one, and rounds it. NaN and the infinities are dropped wherever the field has a type.
 *
 * An event that is sent in the same instant as the caller hangs up may not arrive. Send what must not be
 * lost to your own server.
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
 *
 * An event that does not fit its schema is dropped and the call goes on. The log says which field and
 * why, and never what was in it. Send long ids as text: a whole number above 2^53 is not exact in
 * JavaScript, and an event with one is dropped, see `defineEvent`.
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
   * which is logged without its values. Nor does one fit whose message has more than 2,000 arrays
   * and objects inside each other. Never throws.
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
      // The app chose the name.
      log.warning('no app event answers to what the app sent; the app knows an act this brain does not')
      log.debug(`no app event answers to ${pyRepr(name)}; the app knows an act this brain does not`)
      return null
    }
    const sent = msg.data['payload']
    const payload = isObject(sent) ? sent : {}
    const shown = (field: string): string => (isDeclared(field, known.input) ? pyRepr(field) : 'a field that the event does not have')
    // The page is not to blame for a schema that fails, and a page must never end a call.
    try {
      checkFields(payload, shown)
      const unknown = unknownFields(payload, known.input)
      if (unknown.length > 0) {
        refused(name, 1, () => (unknown.length === 1 ? 'it has a field' : `it has ${unknown.length} fields`) + ' that the event does not have')
        return refused(name, unknown.length, (i) => `there is no field ${pyRepr(unknown[i]!)}`, log.debug)
      }
      const number = badNumber(payload, known.input)
      if (number !== null) return refused(name, 1, () => number)
      const result = validateNow(known.definition.schema, payload)
      const { issues } = result
      if (issues !== undefined) return refused(name, issues.length, (i) => reasonAt(partsOf(issues[i]!), payload, known.input))
      const kept = badNumber(payload, known.input, result.value)
      if (kept !== null) return refused(name, 1, () => kept)
      return { event: name, payload: result.value } as never
    } catch (error) {
      const deep = depthReason(error, payload, shown)
      // Not what was thrown: a library's error can quote what somebody said.
      const reason = deep !== null
        ? deep
        : isA(error, AsyncSchemaError) ? error.message : `its schema threw ${kindOf(error)}`
      log.error(`app event ${pyRepr(name)} is dropped: ${reason}`)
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

const partsOf = ({ path = [] }: StandardSchemaV1Issue): (string | number)[] =>
  path.map((part) => (typeof part === 'object' ? part.key : part)).map((key) => (typeof key === 'number' ? key : String(key)))
type StandardSchemaV1Issue = Parameters<typeof pathOf>[0]

/** Which of JavaScript's own errors it is. */
const kindOf = (error: unknown): string =>
  [TypeError, RangeError, ReferenceError, SyntaxError].find((kind) => isA(error, kind))?.name ?? 'an error'

/** How many reasons one line gives. */
const REASONS = 5
/** How many problems it looks at to find them: a schema may say the same thing several times. */
const LOOKED_AT = 50

/**
 * Says where and why, and never what was there. A page can cause hundreds of thousands of problems with one message:
 * a reason is made only for the first ones, and the rest is counted.
 */
function refused(name: string, count: number, reason: (i: number) => string, write: (line: string) => void = log.warning): null {
  const looked = Math.min(count, LOOKED_AT)
  const all = [...new Set(Array.from({ length: looked }, (_, i) => reason(i)))]
  const more = Math.max(all.length - REASONS, 0) + count - looked
  write(`app event ${pyRepr(name)} is dropped: ${all.slice(0, REASONS).join('; ')}${more > 0 ? `; and ${more} more` : ''}`)
  return null
}
