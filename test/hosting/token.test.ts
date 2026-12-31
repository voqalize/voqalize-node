/**
 * The token of a connection. `parity/generated/brainjwt.json` holds what Python says of each token, key
 * and session id. Also here: the two tests of keys in `direct/test_run_session_handoff.py`, and
 * `embedded_voqalize_keys_present_and_valid` of `direct/test_direct_end_to_end.py`.
 */
import { createHmac, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { generatedPath } from '../../parity/runners/bench.ts'
import { VOQALIZE_PUBLIC_KEYS } from '../../src/hosting/keys.ts'
import { keyId, sessionIdBytes, verifyToken, verifyTokenAt } from '../../src/hosting/token.ts'
import type { Clock } from '../../src/internal/clock.ts'
import { setLogSink, type LogRecord } from '../../src/internal/logger.ts'
import { readJson } from '../../src/wire/json.ts'

interface Data {
  readonly keys: Readonly<Record<'A' | 'B' | 'C', { readonly private_pem: string; readonly public_pem: string }>>
  readonly cases: readonly {
    readonly name: string
    readonly token: string
    readonly session_id: string
    readonly keys: readonly string[]
    readonly now: number
    readonly accepts: boolean
    readonly claims: string | null
  }[]
  readonly refused_by_node: Data['cases']
  readonly key_forms: readonly { readonly name: string; readonly pem: string; readonly kid: string; readonly verifies_A: boolean }[]
  readonly session_ids: readonly { readonly id: string; readonly bytes: string }[]
}
const data = JSON.parse(readFileSync(generatedPath('brainjwt.json'), 'utf8')) as Data

/** A clock that stands at a time in seconds, and has no other use. */
const at = (seconds: number): Clock => ({
  now: () => expect.fail('a duration was asked for'),
  wall: () => seconds * 1000,
  setTimer: () => expect.fail('a timer was set'),
})
const check = (token: string | null | undefined, sessionId: string, publicKeys: readonly string[], now: number) =>
  verifyTokenAt(token, sessionId, { publicKeys, allowUnverified: false }, at(now))

let lines: LogRecord[] = []
beforeEach(() => {
  lines = []
  setLogSink((line) => lines.push(line))
})
afterEach(() => setLogSink(null))

const NOW = 1_765_700_000
const SESSION = '3f2c9a4e-6b1d-4c8e-9a7f-2d5e8b1c0a93'
const { A, B, C } = data.keys

const encode = (value: unknown): string =>
  Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url')
const claims = { iss: 'pygato', aud: 'brain', sub: SESSION, exp: NOW + 60 }

function signed(payload: unknown, header: unknown = { alg: 'RS256' }, key = A.private_pem): string {
  const input = `${encode(header)}.${encode(payload)}`
  return `${input}.${sign('sha256', Buffer.from(input), key).toString('base64url')}`
}

describe('the same verdict as Python', () => {
  test.each(data.cases.map((each) => [each.name, each] as const))('%s', (_name, each) => {
    const got = check(each.token, each.session_id, each.keys, each.now)
    expect(got !== null).toBe(each.accepts)
    expect(got).toEqual(each.claims === null ? null : readJson(each.claims))
  })

  const good = data.cases.find((each) => each.name === 'valid')!
  test.each(data.key_forms.map((each) => [each.name, each] as const))('the key written as: %s', (_name, each) => {
    expect(keyId(each.pem)).toBe(each.kid)
    expect(check(good.token, good.session_id, [each.pem], good.now) !== null).toBe(each.verifies_A)
  })

  test.each(data.session_ids.map((each) => [each.id.slice(0, 60), each] as const))('the bytes of the session id %j', (_name, each) => {
    expect(Buffer.from(sessionIdBytes(each.id)).toString('hex')).toBe(each.bytes)
  })

  test.each(data.refused_by_node.map((each) => [each.name, each] as const))('Python takes it and Node says why it does not: %s', (name, each) => {
    expect(each.accepts).toBe(true)
    expect(check(each.token, each.session_id, each.keys, each.now)).toBeNull()
    const part = name.startsWith('header') ? 'its header' : 'its payload'
    const why = name.startsWith('key')
      ? 'publicKeys has a key that is marked for RSA-PSS, and tokens are signed with plain RSA (RS256). Give the plain RSA key'
      : name.includes('deep') ? `${part} is nested too deeply: at most 2,000 levels are allowed` : `${part} is in UTF-16 or UTF-32, and only UTF-8 is read`
    expect(lines).toEqual([
      { level: 'WARNING', message: `session: refused the token for ${SESSION}: ${why}`, error: undefined, call: null },
    ])
  })

  test('a key marked for RSA-PSS does not stand in the way of a good one', () => {
    const pss = data.refused_by_node.find((each) => each.name === 'key marked for RSA-PSS')!
    // With no kid the keys are tried in the order they were given.
    expect(check(signed(claims), SESSION, [...pss.keys, A.public_pem], NOW)).toEqual(claims)
    expect(lines).toEqual([])
  })

  test('the data covers both verdicts', () => {
    expect(data.cases.filter((each) => each.accepts).length).toBeGreaterThan(30)
    expect(data.cases.filter((each) => !each.accepts).length).toBeGreaterThan(80)
  })
})

describe('forgeries', () => {
  test('the token made here is good, so that the ones below fail for their own reason', () => {
    expect(check(signed(claims), SESSION, [A.public_pem], NOW)).toEqual(claims)
  })

  test.each(['none', 'None', 'NONE', '', 'HS256', 'RS384', 'PS256', 'ES256', null, 0, ['RS256']])('alg %j is refused, even over a good RS256 signature', (alg) => {
    expect(check(signed(claims, { alg }), SESSION, [A.public_pem], NOW)).toBeNull()
  })
  test('alg none with no signature', () => {
    expect(check(`${encode({ alg: 'none' })}.${encode(claims)}.`, SESSION, [A.public_pem], NOW)).toBeNull()
    expect(check(`${encode({ alg: 'RS256' })}.${encode(claims)}.`, SESSION, [A.public_pem], NOW)).toBeNull()
  })
  test.each(['HS256', 'RS256'])('the public key as the secret of an HMAC, with alg %s', (alg) => {
    const input = `${encode({ alg })}.${encode(claims)}`
    const der = createPublicKey(A.public_pem).export({ type: 'spki', format: 'der' })
    for (const secret of [A.public_pem, A.public_pem.trim(), der]) {
      const mac = createHmac('sha256', secret).update(input).digest('base64url')
      expect(check(`${input}.${mac}`, SESSION, [A.public_pem], NOW)).toBeNull()
    }
  })
  test('PSS padding under the name RS256', () => {
    const input = `${encode({ alg: 'RS256' })}.${encode(claims)}`
    const signature = sign('sha256', Buffer.from(input), { key: createPrivateKey(A.private_pem), padding: 6 /* PSS */ })
    expect(check(`${input}.${signature.toString('base64url')}`, SESSION, [A.public_pem], NOW)).toBeNull()
  })
  test('a key of another kind, over its own good signature', () => {
    for (const { privateKey, publicKey } of [
      generateKeyPairSync('ec', { namedCurve: 'P-256' }),
      generateKeyPairSync('rsa-pss', { modulusLength: 2048 }),
    ]) {
      const token = signed(claims, { alg: 'RS256' }, privateKey.export({ type: 'pkcs8', format: 'pem' }) as string)
      const pem = publicKey.export({ type: 'spki', format: 'pem' }) as string
      expect(check(token, SESSION, [pem], NOW)).toBeNull()
    }
  })
  test('a key inside the token is never used', () => {
    const jwk = createPublicKey(C.public_pem).export({ format: 'jwk' })
    for (const header of [{ alg: 'RS256', jwk }, { alg: 'RS256', jwk, kid: keyId(A.public_pem) }, { alg: 'RS256', x5c: [C.public_pem] }]) {
      expect(check(signed(claims, header, C.private_pem), SESSION, [A.public_pem], NOW)).toBeNull()
    }
  })
  test('another session, and no agent check: that is for the caller', () => {
    expect(check(signed(claims), 'another', [A.public_pem], NOW)).toBeNull()
    expect(lines.map((line) => [line.level, line.message])).toEqual([['WARNING', 'session: token sub != session id for another']])
    expect(check(signed({ ...claims, agent_id: 'anyone' }), SESSION, [A.public_pem], NOW)).toMatchObject({ agent_id: 'anyone' })
  })
  test('what stands on Object.prototype is not in the token', () => {
    const polluted = Object.prototype as Record<string, unknown>
    try {
      Object.assign(polluted, { alg: 'RS256', ...claims })
      expect(check(signed({}, {}), SESSION, [A.public_pem], NOW)).toBeNull()
      expect(check(signed({}, { alg: 'RS256' }), SESSION, [A.public_pem], NOW)).toBeNull()
    } finally {
      for (const name of ['alg', ...Object.keys(claims)]) Reflect.deleteProperty(polluted, name)
    }
  })
  test('there is no leeway', () => {
    const token = signed(claims)
    expect(check(token, SESSION, [A.public_pem], NOW + 59.999)).not.toBeNull()
    expect(check(token, SESSION, [A.public_pem], NOW + 60)).toBeNull()
  })
  test('a nested claim does not stand in for the one that is infinite', () => {
    const digits = '9'.repeat(400)
    const text = (exp: string, nested: string) => JSON.stringify(claims).replace(`"exp":${NOW + 60}`, `"exp":${exp},"more":{"exp":${nested}}`)
    expect(check(signed(text(digits, '1e999')), SESSION, [A.public_pem], NOW)).not.toBeNull()
    expect(check(signed(text('1e999', digits)), SESSION, [A.public_pem], NOW)).toBeNull()
    const behind = `{"more":{"exp":1},"list":[[]],${text(digits, '1').slice(1)}`
    expect(check(signed(behind), SESSION, [A.public_pem], NOW)).not.toBeNull()
    // Found by comparing with Python at random: with NaN beside it, it was refused.
    expect(check(signed(text(digits, 'NaN')), SESSION, [A.public_pem], NOW)).not.toBeNull()
    expect(check(signed(text('NaN', digits)), SESSION, [A.public_pem], NOW)).toBeNull()
  })
})

describe('bad input gives null and never throws', () => {
  const token = signed(claims)
  test.each<[string, unknown]>([
    ['null', null], ['undefined', undefined], ['empty', ''], ['a number', 5], ['an object', {}], ['a list', [token]],
    ['bytes', Buffer.from(token)], ['a dot', '.'], ['two dots', '..'], ['three dots', '...'], ['half of a pair', `\ud800${token}`],
    ['a null character', `${token}\0`], ['a line break', `${token}\n`], ['Bearer alone', 'Bearer'], ['Bearer twice', `Bearer Bearer ${token}`],
    ['five megabytes', 'A'.repeat(5_000_000)], ['five megabytes of padding', `${'='.repeat(5_000_000)}.a.a`],
    ['five megabytes of spaces', `Bearer ${' '.repeat(2_500_000)}x${' '.repeat(2_500_000)}`],
  ])('%s', (_name, bad) => {
    expect(check(bad as string, SESSION, [A.public_pem], NOW)).toBeNull()
  })
  test('keys that are no keys', () => {
    const bad = [5, null, {}, '', '\ud800', '-----BEGIN PUBLIC KEY-----', '-----BEGIN PUBLIC KEY----------END PUBLIC KEY-----'] as string[]
    expect(check(token, SESSION, bad, NOW)).toBeNull()
    expect(check(token, SESSION, undefined as never, NOW)).toBeNull()
  })
  test('nothing of the token is logged', () => {
    check(`${token}x`, SESSION, [A.public_pem], NOW)
    check(signed({ ...claims, sub: 'secret' }), SESSION, [A.public_pem], NOW)
    expect(JSON.stringify(lines)).not.toMatch(/secret|eyJ/)
  })
})

describe('allowUnverified', () => {
  const allow = (allowUnverified: unknown) =>
    verifyTokenAt('nonsense', SESSION, { publicKeys: [], allowUnverified: allowUnverified as boolean }, at(NOW))
  test('looks at nothing', () => expect(allow(true)).toEqual({}))
  test.each(['false', 'true', 1, {}])('is only the value true, and not %j', (value) => expect(allow(value)).toBeNull())
})

test('verifyToken uses the real time', () => {
  const now = Math.floor(Date.now() / 1000)
  const options = { publicKeys: [A.public_pem], allowUnverified: false }
  expect(verifyToken(signed({ ...claims, exp: now + 600 }), SESSION, options)).not.toBeNull()
  expect(verifyToken(signed({ ...claims, exp: now - 600 }), SESSION, options)).toBeNull()
})

// From direct/test_run_session_handoff.py

test('kid picks the named key, and a missing or unknown kid falls back', () => {
  const publicKeys = [A.public_pem, B.public_pem]
  expect(keyId(A.public_pem)).not.toBe(keyId(B.public_pem))
  expect(keyId(A.public_pem)).toHaveLength(16)
  for (const kid of [{ kid: keyId(B.public_pem) }, {}, { kid: '0000000000000000' }]) {
    expect(check(signed(claims, { alg: 'RS256', ...kid }, B.private_pem), SESSION, publicKeys, NOW)).toEqual(claims)
  }
  // A kid cannot vouch for a key: naming A on a token signed by an unknown key fails.
  expect(check(signed(claims, { alg: 'RS256', kid: keyId(A.public_pem) }, C.private_pem), SESSION, publicKeys, NOW)).toBeNull()
})

test('the key id of the embedded production key is stable', () => {
  // The signer computes the same value from its own key, so a change here breaks the match with it.
  expect(keyId(VOQALIZE_PUBLIC_KEYS[0]!)).toBe('5bdf529e75df87c3')
})

// From direct/test_direct_end_to_end.py

test('embedded Voqalize keys are present and valid', () => {
  expect(VOQALIZE_PUBLIC_KEYS.length).toBeGreaterThan(0)
  for (const pem of VOQALIZE_PUBLIC_KEYS) expect(createPublicKey(pem).asymmetricKeyType).toBe('rsa')
})
