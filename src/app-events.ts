import type { RTVIMessage } from './events.ts'
import { notImplemented } from './internal/not-implemented.ts'
import type { Schema } from './schema.ts'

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
  _name: Name,
  _schema: Schema<Input, Output>,
): EventDefinition<Name, Output> {
  return notImplemented('defineEvent', 1)
}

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
  constructor(..._events: Definitions) {
    notImplemented('AppEvents', 1)
  }

  /**
   * The event in this message, or null when it is not one of these or does not fit its schema,
   * which is logged. Never throws.
   */
  parse(_msg: RTVIMessage): {
    [I in keyof Definitions]: Definitions[I] extends EventDefinition<infer Name, infer Payload>
      ? AppEvent<Name, Payload>
      : never
  }[number] | null {
    return notImplemented('AppEvents.parse', 1)
  }

  /** How many events there are. */
  get size(): number {
    return notImplemented('AppEvents.size', 1)
  }

  /** The definitions, in the order you gave them. */
  [Symbol.iterator](): IterableIterator<Definitions[number]> {
    return notImplemented('AppEvents[Symbol.iterator]', 1)
  }
}
