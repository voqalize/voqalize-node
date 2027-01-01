import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { BRAIN_AUDIENCE, keyId } from '../hosting/token.ts'
import type { Clock } from '../internal/clock.ts'
import { handled } from '../internal/promises.ts'
import { errorMessage, isA } from '../internal/safe-text.ts'
import { systemClock } from '../internal/system-clock.ts'
import { ConnectTimeout, openLink, RefusedUpgrade, type Link } from '../wire/transport.ts'
import { ConnectionClosed, named } from './errors.ts'

/** A connection to a brain, as Voqalize opens one. */
export class DirectConnection {
  readonly #url: string
  readonly #token: string | null
  #clock: Clock = systemClock
  #link: Link | null = null
  #closedHere = false
  /** The last message to send. The next one goes after it. */
  #last: Promise<void> = Promise.resolve()

  /** `token` is sent as `Authorization: Bearer …`, or no such header when null. */
  constructor(brainUrl: string, sessionId: string, options: { readonly token: string | null }) {
    this.#url = withSessionId(brainUrl, sessionId)
    this.#token = options.token
  }

  /** The same with a clock. @internal */
  static withClock(clock: Clock, ...args: ConstructorParameters<typeof DirectConnection>): DirectConnection {
    const connection = new DirectConnection(...args)
    connection.#clock = clock
    return connection
  }

  /** The brain's URL with the `session_id`. */
  get url(): string {
    return this.#url
  }

  /** The code with which the connection was closed, or null while it is open. */
  get closeCode(): number | null {
    return this.#link?.closed?.code ?? null
  }

  /** Connects. */
  connect(): Promise<void> {
    return handled(this.#connect())
  }

  /** Sends one message. */
  sendPayload(payload: Uint8Array): Promise<void> {
    const sent = this.#last.then(() => this.#send(payload))
    this.#last = sent.catch(() => {})
    return handled(sent)
  }

  /** Waits for the next message. Rejects when the connection is closed. */
  recvPayload(): Promise<Uint8Array> {
    return handled(this.#receive())
  }

  /** Disconnects. */
  async close(): Promise<void> {
    if (this.#link === null) return
    this.#closedHere ||= this.#link.closed === null
    await this.#link.close(1000)
  }

  async #connect(): Promise<void> {
    const headers: Record<string, string> = this.#token ? { Authorization: `Bearer ${this.#token}` } : {}
    const problem = urlProblem(this.#url)
    if (problem !== null) throw named('InvalidURI', `${this.#url} isn't a valid URI: ${problem}`)
    try {
      this.#link = await openLink(this.#url, headers, this.#clock).link
    } catch (error) {
      if (isA(error, ConnectTimeout)) throw named('TimeoutError', 'timed out during opening handshake')
      if (isA(error, RefusedUpgrade)) {
        throw named('InvalidStatus', `server rejected WebSocket connection: HTTP ${error.status}`)
      }
      // A name such as localhost has several addresses, and then the error of each is in a list.
      const each = isA(error, AggregateError) ? (error.errors as unknown[]) : [error]
      throw named('ConnectionError', `cannot connect to the brain: ${each.map(errorMessage).join(', ')}`, { cause: error })
    }
  }

  async #send(payload: Uint8Array): Promise<void> {
    const link = this.#connected()
    if (await link.send(payload)) return
    await link.gone
    throw this.#closedError(link)
  }

  async #receive(): Promise<Uint8Array> {
    const link = this.#connected()
    while (link.inbox.length === 0) {
      if (link.closed !== null) throw this.#closedError(link)
      await link.arrival()
    }
    // A text is no message of the wire. As in Python it reads as an empty one, which the driver skips.
    return link.take() ?? new Uint8Array()
  }

  #connected(): Link {
    if (this.#link === null) throw new Error('DirectConnection: connect() first')
    return this.#link
  }

  #closedError(link: Link): ConnectionClosed {
    return new ConnectionClosed(link.closed!, this.#closedHere)
  }
}

/** What Python's client finds wrong with a URL. `ws` would take http and https for ws and wss. */
function urlProblem(url: string): string | null {
  const [, scheme = '', authority = ''] = /^[\0- ]*(?:([^:/?#]*):)?(?:\/\/([^/?#]*))?/.exec(url)!
  if (!/^wss?$/i.test(scheme)) return "scheme isn't ws or wss"
  const [host = '', user] = authority.split('@').toReversed()
  if (/^(?::|$)/.test(host)) return "hostname isn't provided"
  if (/#./s.test(url)) return 'fragment identifier is meaningless'
  return user !== undefined && !user.includes(':') ? 'username provided without password' : null
}

/** The brain's URL with `session_id` as its last parameter. The rest of it stays as it is. */
function withSessionId(brainUrl: string, sessionId: string): string {
  const [, start = '', query = '', hash = ''] = /^([^?#]*)(?:\?([^#]*))?(#.*)?$/s.exec(brainUrl)!
  const parameters = new URLSearchParams(query)
  parameters.delete('session_id')
  parameters.append('session_id', sessionId)
  // The two characters that Python writes in another way.
  const lower = start.replace(/^[a-z][a-z0-9+.-]*:/i, (scheme) => scheme.toLowerCase())
  return `${lower}?${parameters.toString().replaceAll('*', '%2A').replaceAll('%7E', '~')}${hash}`
}

// ─── The token ───────────────────────────────────────────────────────────────

/** A pair of keys for a test: sign with one, and have the brain check with the other. */
export interface Keypair {
  /** For `mintVoqalizeToken`, as PEM text. */
  readonly privatePem: string
  /** For the brain's `publicKeys`, as PEM text. */
  readonly publicPem: string
}

/** Makes a new pair of keys. */
export function generateKeypair(): Keypair {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  })
  return { privatePem: privateKey, publicPem: publicKey }
}

/** The account in the tokens. Voqalize's own name one too, and the SDK shows it nowhere. */
const ACCOUNT = 'organization_conformance'

interface TokenOptions {
  readonly privateKeyPem: string
  readonly sessionId: string
  readonly agentId: string
  readonly ttlMs?: number | undefined
}

/** Makes a token like the one with which Voqalize connects to your brain. */
export function mintVoqalizeToken(options: {
  /** The key to sign with, as PEM text. */
  readonly privateKeyPem: string
  /** The call that the token is for. */
  readonly sessionId: string
  /** The agent that the call is for. */
  readonly agentId: string
  /** How long it is valid, 60000 by default. */
  readonly ttlMs?: number | undefined
}): string {
  return mintTokenAt(options, systemClock)
}

/** The same with a clock. @internal */
export function mintTokenAt({ privateKeyPem, sessionId, agentId, ttlMs = 60_000 }: TokenOptions, clock: Clock): string {
  const key = signingKey(privateKeyPem)
  const now = clock.wall()
  const publicPem = createPublicKey(key).export({ type: 'spki', format: 'pem' }).toString()
  const header = { alg: 'RS256', kid: keyId(publicPem), typ: 'JWT' }
  const claims = {
    iss: 'pygato',
    aud: BRAIN_AUDIENCE,
    sub: sessionId,
    kind: 'pygato',
    agent_id: agentId,
    organization_id: ACCOUNT,
    iat: Math.floor(now / 1000),
    exp: Math.floor((now + ttlMs) / 1000),
  }
  const signed = [header, claims].map((part) => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.')
  return `${signed}.${sign('sha256', Buffer.from(signed), key).toString('base64url')}`
}

function signingKey(pem: string): KeyObject {
  let key: KeyObject
  try {
    key = createPrivateKey(pem)
  } catch {
    // Not the error of Node: it names a part of OpenSSL, and nothing that helps.
    throw new TypeError('privateKeyPem must be a private key as PEM text, without a password')
  }
  if (key.asymmetricKeyType !== 'rsa') throw new TypeError('privateKeyPem must be an RSA key: tokens are signed with RS256')
  return key
}
