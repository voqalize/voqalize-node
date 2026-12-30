import type { Brain } from '../brain.ts'

/** The agent that a call is for. */
export interface Identity {
  /**
   * The agent's id, as proven by the call's token. Null when no token was checked: with
   * `allowUnverified`, or behind `serve()`.
   */
  readonly agentId: string | null
}

/**
 * Makes the brain of one call. It runs once per call and must return a new brain every time, so
 * that calls share nothing. Pass what your brain needs through it.
 */
export type BrainFactory = (identity: Identity) => Brain

/** The options of `runSession`. */
export type RunSessionOptions = {
  /** Makes the brain of this call. */
  readonly brain: BrainFactory
  /** The `session_id` in the URL that Voqalize connected to. */
  readonly sessionId: string
  /** The `Authorization` header of the connection, with or without `Bearer `. */
  readonly token?: string | null | undefined
  /**
   * The keys to check the token with, as PEM text. Leave it out: Voqalize's own keys are built in.
   */
  readonly publicKeys?: string | readonly string[] | undefined
  /**
   * How many messages may wait in each direction, 256 by default. Past it, new speech and app
   * messages are dropped, and `onError` is told.
   */
  readonly queueSize?: number | undefined
} & (
  | {
      /**
       * The id of the agent that this brain serves, or several. A call for any other agent is
       * refused. Required, because Voqalize signs a valid token for every agent it calls: without
       * it, anyone could point an agent of theirs at your URL.
       */
      readonly expectAgent: string | readonly string[]
      readonly allowUnverified?: false | undefined
    }
  | {
      /** Accepts a connection without checking its token. For local development only. */
      readonly allowUnverified: true
      readonly expectAgent?: string | readonly string[] | undefined
    }
)

/** The options of `attach`. */
export type AttachOptions = {
  /** Makes the brain of each call. */
  readonly brain: BrainFactory
  /** The path that Voqalize connects to, such as `'/brain'`. Other paths are left to your app. */
  readonly path: string
  /**
   * Stops it, for a server that shuts down: no new call is accepted, and every call that runs is
   * closed after its `onSessionEnd`. Your server's `close` callback comes when all have ended.
   */
  readonly signal?: AbortSignal | undefined
  /**
   * The keys to check the token with, as PEM text. Leave it out: Voqalize's own keys are built in.
   */
  readonly publicKeys?: string | readonly string[] | undefined
  /**
   * How many messages may wait in each direction, 256 by default. Past it, new speech and app
   * messages are dropped, and `onError` is told.
   */
  readonly queueSize?: number | undefined
} & (
  | {
      /**
       * The id of the agent that this brain serves, or several. A call for any other agent is
       * refused. Required, because Voqalize signs a valid token for every agent it calls: without
       * it, anyone could point an agent of theirs at your URL.
       */
      readonly expectAgent: string | readonly string[]
      readonly allowUnverified?: false | undefined
    }
  | {
      /** Accepts connections without checking their token. For local development only. */
      readonly allowUnverified: true
      readonly expectAgent?: string | readonly string[] | undefined
    }
)

/** The options of `serve`. */
export type ServeOptions = {
  /** The version of your brain. Voqalize shows it beside your agent's calls. */
  readonly version: string
  /** The address to connect to, as the console shows it. */
  readonly cortexUrl: string
  /** Stops serving: every call is closed, and `serve` returns. */
  readonly signal?: AbortSignal | undefined
  /** How many messages of one call may wait in each direction, 256 by default. */
  readonly queueSize?: number | undefined
} & (
  | {
      /** Your agent's secret key, which starts with `sk_`. */
      readonly apiKey: string
      readonly authorizationProvider?: undefined
    }
  | {
      /**
       * Gives the whole `Authorization` header, such as `'Bearer …'`, when you sign in with a token
       * that expires and not with a key. It is asked again each time `serve` connects. It must
       * return at once, so keep a fresh token ready.
       */
      readonly authorizationProvider: () => string
      readonly apiKey?: undefined
    }
)
