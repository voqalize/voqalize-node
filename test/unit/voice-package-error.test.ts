/** What the brains tell of an error of a model's package. */
import { afterEach, beforeEach, expect, test } from 'vitest'
import { packageError } from '../../src/voice/package-error.ts'
import { captureLogs } from '../support/session.ts'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => { logs = captureLogs() })
afterEach(() => logs.stop())

class ApiTrouble extends Error {}
const told = (error: unknown, more: { key?: unknown; code?: unknown; timedOut?: boolean } = {}): Error =>
  packageError(error, { provider: 'Model', key: 'a-key', timedOut: false, ...more })
const causes = (...codes: unknown[]): Error =>
  codes.reduceRight<Error | undefined>((cause, code) => Object.assign(new Error('x', { cause }), code === undefined ? {} : { code }), undefined)!
const endless: { cause?: unknown } = {}
endless.cause = endless
const hostile = new Proxy({}, { get: () => { throw new Error('no') }, getPrototypeOf: () => { throw new Error('no') } })

test.each<[string, unknown, string, string]>([
  ['an error without anything', new Error('said'), 'Error', ''],
  ['one of a class without a name', new ApiTrouble('said'), 'ApiTrouble', ''],
  ['one with a name', Object.assign(new ApiTrouble('said'), { name: 'Named' }), 'Named', ''],
  ['a status and a code', Object.assign(new Error('said'), { status: 429, code: 'slow_down' }), 'Error', ': 429 slow_down'],
  ['a status that is no number', Object.assign(new Error('said'), { status: 'said' }), 'Error', ''],
  ['the code of a cause', causes(undefined, null, 'ECONNREFUSED'), 'Error', ': ECONNREFUSED'],
  ['the fifth in a row, no further', causes(undefined, undefined, undefined, undefined, 'FIFTH'), 'Error', ': FIFTH'],
  ['the sixth', causes(undefined, undefined, undefined, undefined, undefined, 'SIXTH'), 'Error', ''],
  ['a cause of itself', endless, 'Error', ''],
  ['a code that is a text', causes('what was said'), 'Error', ''],
  ['a code of digits', causes('5550123'), 'Error', ''],
  ['a code that is a number', causes(5550123), 'Error', ''],
  ['a very long code', causes('a'.repeat(42)), 'Error', ''],
  ['a text that was thrown', 'said', 'Error', ''],
  ['nothing', undefined, 'Error', ''],
  ['an object that cannot be read', hostile, 'Error', ''],
])('%s', (_, error, name, reason) => {
  const safe = told(error)
  expect([safe.name, safe.message]).toEqual([name, `the request to Model failed${reason}. What it said is logged at DEBUG`])
  expect('status' in safe).toBe(reason.includes('429'))
  expect(safe.cause).toBeUndefined()
})

test('a code that is given comes first', () => expect(told(causes('OTHER'), { code: 'GIVEN' }).message).toContain('failed: GIVEN.'))

test('its own timeout', () => {
  expect(told(new Error('said'), { timedOut: true })).toMatchObject({
    name: 'TimeoutError', message: 'the request to Model was stopped: it took longer than the timeout of the client',
  })
})

test.each([['a-key', 'with *** and ***'], ['', 'with a-key and a-key'], [undefined, 'with a-key and a-key'], [() => 'x', 'with a-key and a-key']])(
  'the text is at DEBUG, without the key (%s)', (key, text) => {
    told('with a-key and a-key', { key })
    expect(logs.lines.map(({ level, message }) => [level, message])).toEqual([['DEBUG', `model: the request failed: ${text}`]])
  },
)
