import type { BrainFactory } from '../hosting/options.ts'
import { notImplemented } from '../internal/not-implemented.ts'

/** The options of `BrainServer` and `brainServer`. */
export type BrainServerOptions = {
  /** `'127.0.0.1'` by default. */
  readonly host?: string | undefined
  /** Any free port by default. */
  readonly port?: number | undefined
} & (
  | {
      /** The keys to check the token with, as PEM text: `generateKeypair().publicPem`. */
      readonly publicKeys: string | readonly string[]
      /** The id of the agent that the brain serves, or several. */
      readonly expectAgent: string | readonly string[]
      readonly allowUnverified?: false | undefined
    }
  | {
      /** Accepts connections without checking their token. */
      readonly allowUnverified: true
      readonly publicKeys?: string | readonly string[] | undefined
      readonly expectAgent?: string | readonly string[] | undefined
    }
)

/** Serves a brain on your own machine, for a test. */
export class BrainServer {
  constructor(_brain: BrainFactory, _options: BrainServerOptions) {
    notImplemented('BrainServer', 3)
  }

  /** The port it listens on. Throws before `start`. */
  get port(): number {
    return notImplemented('BrainServer.port', 3)
  }

  /** The URL to give to `ScenarioContext` and `runSuite`. Throws before `start`. */
  get url(): string {
    return notImplemented('BrainServer.url', 3)
  }

  /** Begins to listen. Returns the port. */
  start(): Promise<number> {
    return notImplemented('BrainServer.start', 3)
  }

  /** Stops, and closes every connection. */
  close(): Promise<void> {
    return notImplemented('BrainServer.close', 3)
  }

  /** The same as `close`, for `await using`. */
  [Symbol.asyncDispose](): Promise<void> {
    return notImplemented('BrainServer[Symbol.asyncDispose]', 3)
  }
}

/** Starts a `BrainServer`: `await using server = await brainServer(() => new MyBrain(), options)`. */
export function brainServer(
  _brain: BrainFactory,
  _options: BrainServerOptions,
): Promise<BrainServer> {
  return notImplemented('brainServer', 3)
}
