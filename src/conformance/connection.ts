import { notImplemented } from '../internal/not-implemented.ts'

/** A connection to a brain, as Voqalize opens one. */
export class DirectConnection {
  /** `token` is sent as `Authorization: Bearer …`, or no such header when null. */
  constructor(
    _brainUrl: string,
    _sessionId: string,
    _options: { readonly token: string | null },
  ) {
    notImplemented('DirectConnection', 3)
  }

  /** The brain's URL with the `session_id`. */
  get url(): string {
    return notImplemented('DirectConnection.url', 3)
  }

  /** The code with which the connection was closed, or null while it is open. */
  get closeCode(): number | null {
    return notImplemented('DirectConnection.closeCode', 3)
  }

  /** Connects. */
  connect(): Promise<void> {
    return notImplemented('DirectConnection.connect', 3)
  }

  /** Sends one message. */
  sendPayload(_payload: Uint8Array): Promise<void> {
    return notImplemented('DirectConnection.sendPayload', 3)
  }

  /** Waits for the next message. Rejects when the connection is closed. */
  recvPayload(): Promise<Uint8Array> {
    return notImplemented('DirectConnection.recvPayload', 3)
  }

  /** Disconnects. */
  close(): Promise<void> {
    return notImplemented('DirectConnection.close', 3)
  }
}

/** A pair of keys for a test: sign with one, and have the brain check with the other. */
export interface Keypair {
  /** For `mintVoqalizeToken`, as PEM text. */
  readonly privatePem: string
  /** For the brain's `publicKeys`, as PEM text. */
  readonly publicPem: string
}

/** Makes a new pair of keys. */
export function generateKeypair(): Keypair {
  return notImplemented('generateKeypair', 3)
}

/** Makes a token like the one with which Voqalize connects to your brain. */
export function mintVoqalizeToken(_options: {
  /** The key to sign with, as PEM text. */
  readonly privateKeyPem: string
  /** The call that the token is for. */
  readonly sessionId: string
  /** The agent that the call is for. */
  readonly agentId: string
  /** How long it is valid, 60000 by default. */
  readonly ttlMs?: number | undefined
}): string {
  return notImplemented('mintVoqalizeToken', 3)
}
