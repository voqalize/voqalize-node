/**
 * Port of `unit/test_actions.py`: an action declares what a `ui-command` carries.
 *
 * What cannot exist in Node: the name made from the class name (`defineAction` takes it, because
 * bundlers rename classes) and `populate_by_name` (a JavaScript field has one name, and any name can
 * be written). The tests below say so where Python's test has the other half.
 */
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { defineAction } from '../../src/index.ts'

const OpenItinerary = defineAction('open_itinerary', z.object({ name: z.string() }))

test('the wire name is the name it was given', () => {
  // Python also makes one from the class name. Here it is always written.
  const Explicit = defineAction('totally_different', z.object({ x: z.int().default(0) }))
  expect(Explicit.command).toBe('totally_different')
  expect(Explicit({})).toEqual({ type: 'action', command: 'totally_different', payload: { x: 0 } })
})

test('the payload is the declared fields', () => {
  expect(OpenItinerary({ name: 'Hanoi by train' }).payload).toEqual({ name: 'Hanoi by train' })
})

test('names that are no Python identifier need no alias, at every depth', () => {
  const Leg = z.object({ label: z.string().default(''), from: z.string().default(''), to: z.string().default('') })
  const SearchFlights = defineAction('search_flights', z.object({
    leg_id: z.string(), legs: z.array(Leg).default([]), from: z.string().default(''),
  }))
  expect(SearchFlights({ leg_id: 'out', legs: [{ label: 'BLR → SGN', from: 'BLR', to: 'SGN' }], from: 'top' }).payload)
    .toEqual({ leg_id: 'out', legs: [{ label: 'BLR → SGN', from: 'BLR', to: 'SGN' }], from: 'top' })
  expect(SearchFlights({ leg_id: 'l' }).payload).toEqual({ leg_id: 'l', legs: [], from: '' })
})

describe('what is sent', () => {
  const Rich = defineAction('rich', z.object({
    when: z.date().transform((day) => day.toISOString().slice(0, 10)).pipe(z.iso.date()),
    board: z.enum({ BREAKFAST: 'breakfast' }),
    note: z.string().nullable().default(null),
  }))

  test('dates and enums are JSON scalars', () => {
    expect(Rich({ when: new Date('2026-08-12'), board: 'breakfast' }).payload)
      .toEqual({ when: '2026-08-12', board: 'breakfast', note: null })
  })

  test('a field left out is sent as null', () => {
    const payload = Rich({ when: new Date('2026-08-12'), board: 'breakfast' }).payload
    expect(Object.hasOwn(payload, 'note')).toBe(true)
    expect(payload['note']).toBeNull()
  })
})

test('a field it does not have is refused', () => {
  expect(() => OpenItinerary({ name: 'x', nmae: 'y' } as never)).toThrow(new TypeError("open_itinerary: there is no field 'nmae'"))
})

test('no field can shadow the envelope', () => {
  const Envelope = defineAction('envelope', z.object({
    command: z.string().default('c'), payload: z.string().default('p'), type: z.string().default('t'),
  }))
  expect(Envelope({})).toEqual({ type: 'action', command: 'envelope', payload: { command: 'c', payload: 'p', type: 't' } })
})

test('a field called name is fine', () => {
  expect(OpenItinerary({ name: 'x' }).payload).toEqual({ name: 'x' })
})
