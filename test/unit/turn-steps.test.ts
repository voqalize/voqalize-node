/**
 * Port of the four `report_step` tests of `unit/test_turn_steps.py`: steps of the brain's own work.
 * The other tests of that file are about the ready-made brains, which come in phase 2.
 */
import { expect, test } from 'vitest'
import { Unsupported } from '../../src/index.ts'
import { openSession } from '../support/session.ts'

test('reportStep needs the capability', () => {
  const { session, sent } = openSession([])
  expect(session.canReportSteps).toBe(false)
  expect(() => session.reportStep({ kind: 'database', name: 'orders', durationMs: 5 }, { turnId: 1 })).toThrow(Unsupported)
  expect(sent).toEqual([])
})

test('reportStep outside a turn needs the id of its turn', () => {
  const { session, sent } = openSession()
  session.beganTurn(1)
  expect(() => session.reportStep({ kind: 'database', name: 'orders', durationMs: 5 })).toThrow(/outside a turn/)
  session.reportStep({ kind: 'database', name: 'orders', durationMs: 5, counts: { rows: 14 } }, { turnId: 1 })
  expect(sent).toMatchObject([
    { frame: 'TurnStepFrame', turnId: 1n, kind: 'database', name: 'orders', counts: { rows: 14n }, provider: '' },
  ])
})

test('a step without a start ended just now', async () => {
  const { session, sent, advance } = openSession()
  session.beganTurn(1)
  await advance(40)
  session.reportStep({ kind: 'http', name: 'weather', durationMs: 0 }, { turnId: 1 })
  session.reportStep({ kind: 'http', name: 'weather', durationMs: 15 }, { turnId: 1 })
  session.reportStep({ kind: 'http', name: 'weather', durationMs: 10 ** 6 }, { turnId: 1 })
  session.reportStep({ kind: 'mcp', name: 'calendar', durationMs: 30, startMs: 250 }, { turnId: 1 })
  expect(sent.map((frame) => (frame.frame === 'TurnStepFrame' ? frame.startMs : null))).toEqual([40, 25, 0, 250])
})

test('a step of a turn that the session never saw needs its start', () => {
  const { session } = openSession()
  expect(() => session.reportStep({ kind: 'http', name: 'weather', durationMs: 3 }, { turnId: 99 })).toThrow(/startMs|start_ms/)
})
