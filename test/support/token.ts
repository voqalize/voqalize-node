/** Keys made for a test, and tokens signed with them as Voqalize signs its own. */
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto'

export interface Keys {
  readonly publicPem: string
  readonly privateKey: KeyObject
}

export function makeKeys(): Keys {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  return { publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(), privateKey }
}

const part = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url')

/** The value of an `Authorization` header. `now` is in milliseconds. */
export function bearer(keys: Keys, sessionId: string, claims: Record<string, unknown> = {}, now = Date.now()): string {
  const iat = Math.floor(now / 1000)
  const body = { iss: 'pygato', aud: 'brain', sub: sessionId, iat, exp: iat + 60, ...claims }
  const text = `${part({ alg: 'RS256', typ: 'JWT' })}.${part(body)}`
  return `Bearer ${text}.${sign('RSA-SHA256', Buffer.from(text), keys.privateKey).toString('base64url')}`
}
