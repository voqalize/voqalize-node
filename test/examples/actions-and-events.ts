/** What the brain does on screen, and what the app tells it. */
import { z } from 'zod'
import { AppEvents, Brain, defineAction, defineEvent, type RTVIMessage, type Session } from '../../src/index.ts'

const Row = z.object({ id: z.string(), price: z.number().nullable().default(null) })

export const ShowResults = defineAction('show_results', z.object({ rows: z.array(Row) }))
export const ShowSection = defineAction('show_section', z.object({ name: z.string() }))

const QuantitySet = defineEvent('quantity_set', z.object({ item_id: z.string(), quantity: z.int() }))
const RowRemoved = defineEvent('row_removed', z.object({ item_id: z.string() }))
const EVENTS = new AppEvents(QuantitySet, RowRemoved)

export abstract class Shop extends Brain {
  quantities = new Map<string, number>()

  show(session: Session, rows: { id: string }[]) {
    session.dispatch(ShowResults({ rows }))
  }

  override onRtvi(session: Session, msg: RTVIMessage) {
    const event = EVENTS.parse(msg)                // typed by event name, or null. Never throws
    switch (event?.event) {
      case 'quantity_set':
        this.quantities.set(event.payload.item_id, event.payload.quantity)
        break
      case 'row_removed':
        this.quantities.delete(event.payload.item_id)
        break
      case undefined:
        break
      default:
        event satisfies undefined | null | never
    }
    for (const definition of EVENTS) definition.event satisfies 'quantity_set' | 'row_removed'
  }
}
