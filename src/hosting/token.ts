import { createHash, verify } from 'node:crypto'
import type { Clock } from '../internal/clock.ts'
import { TooDeepError } from '../internal/depth.ts'
import { idForLog } from '../internal/log-text.ts'
import { log } from '../internal/logger.ts'
import { isStrayPromise } from '../internal/promises.ts'
import { pyStrip } from '../internal/py-space.ts'
import { systemClock } from '../internal/system-clock.ts'
import { isWholeNumber, readJson } from '../wire/json.ts'
import { keyIdOf, rsaPublicKey } from './public-key.ts'

/** What the token of a connection says it is for (its `aud`). */
export const BRAIN_AUDIENCE = 'brain'
/** Who signs it (its `iss`). */
const ISSUER = 'pygato'

/**
 * Checks the token of a connection. Returns what the token says, or null when it is missing,
 * forged, expired or for another session. With `allowUnverified` it checks nothing and returns an
 * empty object. A token with more than 2,000 arrays and objects inside each other is refused, too.
 *
 * `runSession` and `attach` do this for you, and check the agent too. After calling this yourself,
 * compare `agent_id` with your agent's id: a token for someone else's agent is valid as well.
 */
export function verifyToken(
  token: string | null | undefined,
  sessionId: string,
  options: { readonly publicKeys: readonly string[]; readonly allowUnverified: boolean },
): Record<string, unknown> | null {
  return verifyTokenAt(token, sessionId, options, systemClock)
}

/** The same with a clock. The caller checks the agent. @internal */
export function verifyTokenAt(
  token: string | null | undefined,
  sessionId: string,
  options: { readonly publicKeys: readonly string[]; readonly allowUnverified: boolean },
  clock: Clock,
): Record<string, unknown> | null {
  // Exactly true: a caller without types may pass the text 'false'.
  if (options.allowUnverified === true) return {}
  if (isStrayPromise(token, 'verifyToken: token') || typeof token !== 'string' || token === '') return null
  try {
    return check(/^bearer /i.test(token) ? pyStrip(token.slice(7)) : token, sessionId, options.publicKeys, clock)
  } catch (error) {
    // Whatever is wrong with it, it is not a good token. What it holds is not for the log. Python
    // says nothing either, but it would have taken these two.
    if (error instanceof OddToken || error instanceof TooDeepError) {
      log.warning(`session: refused the token for ${idForLog(sessionId)}: ${error.message}`)
    }
    return null
  }
}

/** Something that Python takes and that this SDK refuses, so the log says why. */
class OddToken extends Error {}

/** The first 16 hex digits of the SHA-256 of a key: the `kid` that Voqalize puts in its tokens. @internal */
export function keyId(publicPem: string): string {
  return keyIdOf(publicPem)
}

type Json = Record<string, unknown>

/** What Python's `jwt.decode` does with the options that the Python SDK gives it. Throws or returns null. */
function check(token: string, sessionId: string, publicKeys: readonly string[], clock: Clock): Json | null {
  const last = token.lastIndexOf('.')
  const first = token.indexOf('.')
  if (first === last) return null
  const header = readObject(segment(token.slice(0, first)), 'its header')
  const payload = segment(token.slice(first + 1, last))
  const signature = segment(token.slice(last + 1))
  checkHeader(header)

  const kid = own(header, 'kid')
  const signed = Buffer.from(token.slice(0, last))
  // The key that the token names comes first. It cannot vouch for itself: the signature decides, and
  // a token that names none, or one we do not have, is tried against every key.
  const named = (pem: string): boolean => typeof kid === 'string' && kid !== '' && keyId(pem) === kid
  const keys = [...publicKeys.filter(named), ...publicKeys.filter((pem) => !named(pem))]
  let forPss = false
  const good = keys.some((pem) => {
    const key = rsaPublicKey(pem)
    if (key === 'rsa-pss') {
      forPss = true
      return false
    }
    // RS256 and nothing else: plain RSA (PKCS #1 v1.5) with SHA-256, whatever the token says.
    return key !== null && verify('sha256', signed, key, signature)
  })
  if (!good && forPss) {
    throw new OddToken(
      'publicKeys has a key that is marked for RSA-PSS, and tokens are signed with plain RSA (RS256). Give the plain RSA key',
    )
  }
  if (!good) return null

  const claims = readObject(payload, 'its payload')
  checkClaims(claims, payload, clock.wall() / 1000)
  if (own(claims, 'sub') === sessionId) return claims
  log.warning(`session: token sub != session id for ${idForLog(sessionId)}`)
  return null
}

/** Only what the object itself holds, never something from `Object.prototype`. */
const own = (object: Json, name: string): unknown => (Object.hasOwn(object, name) ? object[name] : undefined)

/** One part of a token: base64url, exactly as it is written, with `=` at the end only where it belongs. */
function segment(text: string): Buffer {
  const bare = text.replace(/={1,2}$/, '')
  if (bare !== text && text.length % 4 !== 0) throw new Error('wrong padding')
  const bytes = Buffer.from(bare, 'base64url')
  // Node skips what is not base64url, and takes last digits with bits that say nothing.
  if (bytes.toString('base64url') !== bare) throw new Error('not base64url')
  return bytes
}

function readObject(bytes: Buffer, what: string): Json {
  const value = readJson(readText(bytes, what), what)
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('not an object')
  return value as Json
}

/** The text of a part, as Python's JSON reader sees it: a byte order mark at the start is skipped. */
function readText(bytes: Buffer, what: string): string {
  const [first, second] = bytes
  // Python tells the encodings apart by these. JSON in UTF-8 has no zero byte.
  if (first === 0 || second === 0 || (first === 0xff && second === 0xfe) || (first === 0xfe && second === 0xff)) {
    throw new OddToken(`${what} is in UTF-16 or UTF-32, and only UTF-8 is read`)
  }
  // Python also reads half of a surrogate pair written as three bytes, which is no good UTF-8.
  const parts = bytes.toString('latin1').split(/(\xed[\xa0-\xbf][\x80-\xbf])/)
  return parts
    .map((part, i) => {
      const utf8 = Buffer.from(part, 'latin1')
      if (i % 2 === 1) return String.fromCharCode(0xd000 | ((utf8[1]! & 0x3f) << 6) | (utf8[2]! & 0x3f))
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: i > 0 }).decode(utf8)
    })
    .join('')
}

function checkHeader(header: Json): void {
  if (own(header, 'alg') !== 'RS256') throw new Error('the algorithm is not RS256')
  // `b64: false` says that the payload is somewhere else.
  if (own(header, 'b64') === false) throw new Error('the payload is not in the token')
  if (Object.hasOwn(header, 'kid') && typeof header['kid'] !== 'string') throw new Error('kid is not a string')
  if (!Object.hasOwn(header, 'crit')) return
  // `crit` lists what a reader must understand. The one that is understood is `b64`.
  const { crit } = header
  if (!Array.isArray(crit) || crit.length === 0 || !crit.every((name) => name === 'b64') || !Object.hasOwn(header, 'b64')) {
    throw new Error('crit names something unknown')
  }
}

/** `now` is in seconds. There is no leeway: Python gives none. */
function checkClaims(claims: Json, payload: Buffer, now: number): void {
  const time = (name: string): number => wholeNumber(own(claims, name), name, payload)
  if (Object.hasOwn(claims, 'iat') && time('iat') > now) throw new Error('issued in the future')
  if (Object.hasOwn(claims, 'nbf') && time('nbf') > now) throw new Error('not valid yet')
  // Written this way round so that no odd number passes.
  if (!(time('exp') > now)) throw new Error('expired')
  if (own(claims, 'iss') !== ISSUER) throw new Error('another issuer')
  const aud = own(claims, 'aud')
  const audiences: unknown[] = Array.isArray(aud) ? aud : [aud]
  if (!audiences.every((name) => typeof name === 'string') || !audiences.includes(BRAIN_AUDIENCE)) {
    throw new Error('another audience')
  }
  for (const name of ['sub', 'jti']) {
    if (Object.hasOwn(claims, name) && typeof claims[name] !== 'string') throw new Error(`${name} is not a string`)
  }
}

/**
 * Python's `int()` of a claim: a number loses its fraction, a string may hold a number, and true is 1.
 * Throws for the rest. A time beyond 2^53 is rounded, which changes no answer.
 */
function wholeNumber(value: unknown, name: string, payload: Buffer): number {
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'string') return fromText(value)
  if (typeof value !== 'number') throw new Error(`${name} is not a time`)
  if (Number.isFinite(value)) return Math.trunc(value)
  // A whole number of more than 308 digits is infinite here and a number in Python; 1e999 is infinite in both.
  if (isWholeNumber(readText(payload, 'its payload'), name)) return value
  throw new Error(`${name} is not a time`)
}

function fromText(text: string): number {
  const match = /^([+-]?)(\p{Nd}+(?:_\p{Nd}+)*)$/u.exec(pyStrip(text))
  const digits = [...(match?.[2] ?? '').replaceAll('_', '')]
  if (match === null || digits.length > 4300) throw new Error('not a whole number')
  return Number(match[1]! + digits.map(digitValue).join(''))
}

/** Unicode keeps the ten digits of a script together, so the place among the digits before it is the value. */
function digitValue(digit: string): number {
  const code = digit.codePointAt(0)!
  let first = code
  while (/\p{Nd}/u.test(String.fromCodePoint(first - 1))) first--
  return (code - first) % 10
}

/** What Python makes an id for a session from, when its own id is not a UUID. */
const SESSION_NAMESPACE = Buffer.from('d1e83b8d3a3b4ab59c0c9c8d6f5d8a01', 'hex')

/**
 * The 16 bytes that name a session on a shared connection: the UUID itself, or one made from an id
 * that is not a UUID, as Python makes it. @internal
 */
export function sessionIdBytes(sessionId: string): Uint8Array {
  const uuid = readUuid(sessionId)
  if (uuid !== null) return uuid
  const bytes = createHash('sha1').update(SESSION_NAMESPACE).update(sessionId).digest().subarray(0, 16)
  bytes[6] = (bytes[6]! & 0x0f) | 0x50
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  return bytes
}

/** Python's `uuid.UUID(text)`, which takes more than one spelling, or null. */
function readUuid(text: string): Uint8Array | null {
  const bare = text.replaceAll('urn:', '').replaceAll('uuid:', '').replace(/^[{}]+/, '')
  const hex = trimBraces(bare).replaceAll('-', '')
  if ([...hex].length !== 32) return null
  // Then `int(hex, 16)`, which takes a sign, `0x`, spaces around it, and `_` between two digits.
  const match = /^\+?(?:0[xX]_?)?([\p{Nd}a-fA-F]+(?:_[\p{Nd}a-fA-F]+)*)$/u.exec(pyStrip(hex))
  if (match === null) return null
  const digits = match[1]!.replaceAll('_', '').replace(/(?![0-9])\p{Nd}/gu, (digit) => String(digitValue(digit)))
  return Buffer.from(digits.padStart(32, '0'), 'hex')
}

/** Without the braces at its end. Not a pattern that ends in `$`: it is slow on a long run of them. */
function trimBraces(text: string): string {
  let end = text.length
  while (end > 0 && (text[end - 1] === '{' || text[end - 1] === '}')) end--
  return text.slice(0, end)
}
