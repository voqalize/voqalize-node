import { notImplemented } from '../internal/not-implemented.ts'
import type { VoqalizeDriver } from './driver.ts'

/** A brain did not do what every brain must. The message says what. */
export class ConformanceError extends Error {
  override readonly name = 'ConformanceError'
}

/** The options of `ScenarioContext`. */
export interface ScenarioContextOptions {
  /** The key to sign tokens with, as PEM text. Null sends none, for a brain with `allowUnverified`. */
  readonly privateKeyPem: string | null
  /** The agent to call as, `'agent_conformance'` by default. */
  readonly agentId?: string | undefined
  /** How long to wait for the brain each time, 5000 by default. */
  readonly defaultTimeoutMs?: number | undefined
}

/** Opens calls to the brain that a scenario tests. */
export class ScenarioContext {
  readonly brainUrl: string
  readonly privateKeyPem: string | null
  readonly agentId: string
  readonly defaultTimeoutMs: number

  constructor(_brainUrl: string, _options: ScenarioContextOptions) {
    notImplemented('ScenarioContext', 3)
  }

  /** A new id for a call. */
  newSessionId(): string {
    return notImplemented('ScenarioContext.newSessionId', 3)
  }

  /** Connects to the brain, and gives the driver of the call. */
  connect(
    _options: {
      /**
       * `'valid'`, the default, signs a token. `'none'` sends none. Anything else is sent as the
       * token itself.
       */
      readonly auth?: string | undefined
      /** A new id by default. */
      readonly sessionId?: string | undefined
      /** Another key to sign with, as PEM text. */
      readonly signWith?: string | undefined
    } = {},
  ): Promise<VoqalizeDriver> {
    return notImplemented('ScenarioContext.connect', 3)
  }

  /** Closes every call that it opened. */
  close(): Promise<void> {
    return notImplemented('ScenarioContext.close', 3)
  }

  /** The same as `close`, for `await using`. */
  [Symbol.asyncDispose](): Promise<void> {
    return notImplemented('ScenarioContext[Symbol.asyncDispose]', 3)
  }
}

/** One thing that a brain must do, and the test of it. */
export interface Scenario {
  readonly name: string
  readonly description: string
  /** Rejects when the brain does not do it. */
  readonly run: (context: ScenarioContext) => Promise<void>
  /** Whether only a brain that knows the reference brain's words can pass it. */
  readonly requiresReference: boolean
  /** Its groups, such as `'auth'`. */
  readonly tags: readonly string[]
}

/** The scenarios, in the order they run. */
export const CATALOG: readonly Scenario[] = [
  {
    name: 'greeting',
    description: 'Brain greets on session start (turn 1).',
    run: () => notImplemented('scenario greeting', 3),
    requiresReference: false,
    tags: [],
  },
  {
    name: 'single_turn',
    description: 'One user turn: spoken, completed, one closed bracket.',
    run: () => notImplemented('scenario single_turn', 3),
    requiresReference: false,
    tags: [],
  },
  {
    name: 'multi_turn',
    description: 'Two turns with monotone turn ids, no proactive speech.',
    run: () => notImplemented('scenario multi_turn', 3),
    requiresReference: false,
    tags: [],
  },
  {
    name: 'two_units_one_turn',
    description: 'One turn, two speech units with monotone speech ids.',
    run: () => notImplemented('scenario two_units_one_turn', 3),
    requiresReference: true,
    tags: [],
  },
  {
    name: 'barge_in',
    description: 'Barge-in watermark: cut the tail, answer nothing back.',
    run: () => notImplemented('scenario barge_in', 3),
    requiresReference: true,
    tags: [],
  },
  {
    name: 'brain_error_isolated',
    description: 'A raising brain costs one turn; the next turn answers normally.',
    run: () => notImplemented('scenario brain_error_isolated', 3),
    requiresReference: true,
    tags: ['fault'],
  },
  {
    name: 'brain_error_after_speech_keeps_heard',
    description: 'Speak-then-raise: the bracket closes and heard text is committed.',
    run: () => notImplemented('scenario brain_error_after_speech_keeps_heard', 3),
    requiresReference: true,
    tags: ['fault'],
  },
  {
    name: 'reject_bad_token',
    description: 'Wrong-key token is rejected with close code 4000.',
    run: () => notImplemented('scenario reject_bad_token', 3),
    requiresReference: false,
    tags: ['auth'],
  },
  {
    name: 'heard_truth_conversation',
    description: 'Committed conversation is HEARD text, in order.',
    run: () => notImplemented('scenario heard_truth_conversation', 3),
    requiresReference: true,
    tags: [],
  },
  {
    name: 'heard_truth_barge_in',
    description: 'Barged-in assistant message is the partial heard text, not the tail.',
    run: () => notImplemented('scenario heard_truth_barge_in', 3),
    requiresReference: true,
    tags: [],
  },
  {
    name: 'heard_truth_multi_interruption',
    description: 'Story → interrupt → interrupt → finish: history interleaves partial heard turns in order (the classic implementation trap).',
    run: () => notImplemented('scenario heard_truth_multi_interruption', 3),
    requiresReference: true,
    tags: ['interruption'],
  },
  {
    name: 'heard_truth_barge_in_before_audio',
    description: 'Barge-in before any audio: no assistant message committed, user turn kept.',
    run: () => notImplemented('scenario heard_truth_barge_in_before_audio', 3),
    requiresReference: true,
    tags: ['interruption'],
  },
  {
    name: 'speech_cancel',
    description: 'The brain cancels its own unit mid-play, reads its Finalize, and speaks again on the same turn.',
    run: () => notImplemented('scenario speech_cancel', 3),
    requiresReference: true,
    tags: ['interruption'],
  },
  {
    name: 'action_dispatch',
    description: 'UI action fired by the brain arrives as a ui-command with a nested payload.',
    run: () => notImplemented('scenario action_dispatch', 3),
    requiresReference: true,
    tags: [],
  },
  {
    name: 'app_message_delivery',
    description: 'A non-responding app message reaches on_rtvi.',
    run: () => notImplemented('scenario app_message_delivery', 3),
    requiresReference: true,
    tags: [],
  },
  {
    name: 'user_idle',
    description: 'Idle trigger opens a turn; on_user_idle re-engages, no phantom user turn recorded.',
    run: () => notImplemented('scenario user_idle', 3),
    requiresReference: true,
    tags: ['initiation'],
  },
  {
    name: 'app_message_never_speaks',
    description: 'An app message is delivered but never takes the floor.',
    run: () => notImplemented('scenario app_message_never_speaks', 3),
    requiresReference: true,
    tags: ['initiation'],
  },
]
