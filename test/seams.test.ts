/** What the internal interfaces promise the builders of phase 1, as far as it is written already. */
import { expect, expectTypeOf, test } from 'vitest'
import type { ServeOptions } from '../src/index.ts'
import type { Lanes } from '../src/internal/lanes.ts'
import type { Emitter, SessionRunner } from '../src/internal/runner.ts'
import { SessionCore } from '../src/internal/session-core.ts'
import { SurrogateHold } from '../src/internal/text.ts'
import { systemClock } from '../src/internal/system-clock.ts'
import { SpeechObs, TurnObs } from '../src/conformance/index.ts'
import { SessionStartFrame, type SpeechChunkFrame } from '../src/wire/index.ts'

test('who sends a frame learns whether it was dropped, and unsent chunks can be taken back', () => {
  expectTypeOf<Emitter['send']>().returns.toEqualTypeOf<boolean>()
  expectTypeOf<SessionRunner['send']>().returns.toEqualTypeOf<boolean>()
  type RemoveChunks = (speechIds: ReadonlySet<bigint>) => readonly SpeechChunkFrame[]
  expectTypeOf<Emitter['removeChunks']>().toEqualTypeOf<RemoveChunks>()
  expectTypeOf<SessionRunner['removeChunks']>().toEqualTypeOf<RemoveChunks>()
  expectTypeOf<Lanes['removeChunks']>().toEqualTypeOf<RemoveChunks>()
})

test('serve takes exactly one way to sign in', () => {
  const rest = { version: '1', cortexUrl: 'wss://example.com' }
  const authorizationProvider = () => 'Bearer t'
  const options: ServeOptions[] = [
    { ...rest, apiKey: 'k' },
    { ...rest, authorizationProvider },
    // @ts-expect-error neither
    { ...rest },
    // @ts-expect-error both
    { ...rest, apiKey: 'k', authorizationProvider },
  ]
  expect(options).toHaveLength(4)
})

const session = (init: unknown) => new SessionCore({
  start: new SessionStartFrame({ sessionId: 's', turnId: 1n, init, initJson: JSON.stringify(init) }),
  agentId: null,
  emitter: { send: () => true, removeChunks: () => [] },
  clock: systemClock,
})

test.each([[[1]], [null], [5], ['x'], [true]])('a session cannot start on %j as its init, as in Python', (init) => {
  expect(() => session(init)).toThrow(TypeError)
})

// Python's dict() takes these by accident. The owner approved refusing every list.
test.each([[[]], [[['a', 1]]]])('a session cannot start on the list %j as its init, unlike in Python', (init) => {
  expect(() => session(init)).toThrow(TypeError)
})

test.each([[{ a: 1 }, { a: 1 }], [{}, {}], ['', {}]])('init %j is read as %j', (init, expected) => {
  expect(session(init).init).toEqual(expected)
})

test('half an emoji waits for its other half, and is let go at the end', () => {
  const [high, low] = ['\ud83d', '\ude42']
  const hold = new SurrogateHold()
  expect([hold.push(`a${high}`), hold.push(`${low}b`), hold.flush()]).toEqual(['a', '🙂b', ''])
  expect([hold.push(high), hold.push(''), hold.push('x')]).toEqual(['', '', '\ufffdx'])
  expect([hold.push(`c${high}`), hold.flush(), hold.flush()]).toEqual(['c', '\ufffd', ''])
  expect(hold.push(`${low}d`)).toBe('\ufffdd')
})

test('what the driver saw can be made with every field, as in Python', () => {
  const unit = new SpeechObs({
    speechId: 1, startedMs: 0, ended: true, endedMs: 9, texts: ['a', 'b'], textTimesMs: [1, 2], cancelled: true,
  })
  expect(unit).toMatchObject({ ended: true, endedMs: 9, text: 'ab', textTimesMs: [1, 2], cancelled: true })
  expect(new SpeechObs({ speechId: 1, startedMs: 0 })).toMatchObject({ ended: false, endedMs: null, texts: [], cancelled: false })
  const turn = new TurnObs({ turnId: 2, units: [unit], finalized: new Set([1]) })
  expect(turn).toMatchObject({ turnId: 2, completed: true })
  expect(turn.finalized.has(1)).toBe(true)
  expect(new TurnObs({ turnId: 2 }).completed).toBe(false)
})
