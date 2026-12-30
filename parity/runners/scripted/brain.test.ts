import { expect, test } from 'vitest'
import { defineAction } from '../../../src/actions.ts'
import { Brain } from '../../../src/brain.ts'
import { notImplemented } from '../../../src/internal/not-implemented.ts'
import { throwawaySdk } from '../fake/throwaway-sdk.ts'
import { readCase, runCase } from '../frames.ts'
import { parseJson } from '../lossless.ts'
import { camel, errorText, Gates, unknownActions } from './brain.ts'
import { loadSdk, type Sdk } from './sdk.ts'

const error = (name: string, message: string, more: object = {}): Error => Object.assign(new Error(message), { name }, more)

test('the kind of an error comes from its name', () => {
  expect(errorText(error('Unsupported', 'a'))).toBe('!Unsupported: a')
  expect(errorText(error('WireError', 'a'))).toBe('!WireError: a')
  expect(errorText(error('ConfigError', 'a'))).toBe('!ConfigError: a')
  expect(errorText(error('TimeoutError', 'a'))).toBe('!Timeout: a')
  expect(errorText(error('RequestRejected', 'a', { code: 'unsupported_voice' }))).toBe('!RequestRejected(code="unsupported_voice"): a')
  expect(errorText(error('RequestRejected', 'a', { code: null }))).toBe('!RequestRejected(code=null): a')
  expect(errorText(new RangeError('a'))).toBe('!error: a')
  expect(errorText('thrown text')).toBe('!error: thrown text')
})

test('names go from Python to Node only for the SDK\'s own fields', () => {
  expect(['first_output_ms', 'voice', 'after_ms'].map(camel)).toEqual(['firstOutputMs', 'voice', 'afterMs'])
})

test('a script with an action nobody has is found before the session runs', () => {
  expect(unknownActions(parseJson('{"greet": {"*": [{"do": "sing"}, {"do": "raise"}]}, "idle": {"1": [{"do": "hum"}]}}'))).toEqual(['sing', 'hum'])
  expect(unknownActions(null)).toEqual([])
})

test('a gate may open before anyone waits at it', async () => {
  const gates = new Gates()
  gates.open('g')
  await gates.wait('g')
})

test('a turn whose speech is refused is closed, not cut', async () => {
  const c = readCase(
    `{"name": "refused", "brain": {"message": {"x": [{"do": "chunk", "text": "no unit"}, {"do": "say", "text": "never"}]}}, "steps": [
      {"send": {"session_start": {"session_id": "s", "turn_id": 1, "wire_version": 3}}},
      {"send": {"user_message": {"turn_id": 2, "text": "x"}}},
      {"close": true}]}`,
    'refused',
  )
  const got = await runCase(throwawaySdk, c)
  expect(got.steps[1]).toEqual({ frames: [], log: ['[message x] called language=""', '[message x] closed'] })
})

test('the runners get the SDK in src/', async () => {
  const sdk = await loadSdk()
  expect(sdk.source).toMatch(/^@voqalize\/agent-sdk \d/)
  expect(sdk).toMatchObject({ Brain, defineAction })
})

test('an SDK that is not written yet fails the case, and does not stop the run', async () => {
  const unwritten: Sdk = { ...throwawaySdk, defineAction: () => notImplemented('defineAction', 1) }
  const got = await runCase(unwritten, readCase('{"name": "x", "brain": {}, "steps": [{"close": true}]}', 'x'))
  expect(got.ended).toBe('error')
})
