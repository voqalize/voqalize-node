import { notImplemented } from '../internal/not-implemented.ts'
import type { StageEvent } from './messages.ts'
import type { StageSpec } from './spec.ts'

/** What one event changed in the mirror. */
export interface Folded {
  /** Says what this is, among what `Stage.handle` returns. */
  readonly type: 'folded'
  /** The slice that the event is about. */
  readonly slice: string
  /** How many events have changed that slice. */
  readonly version: number
  /** The line for the model, for `appendNote`, or null when there is nothing to say. */
  readonly note: string | null
  /** Whether the slice is different now. */
  readonly changed: boolean
  /** What the agent should say about it of its own accord, as an instruction for the model, or null. */
  readonly ask: string | null
}

/**
 * What the page shows, as far as its events told. The model gets one short line for each event, and
 * reads the rest when it needs it, through a tool of yours that returns `mirror.read('cart')`.
 */
export class Mirror {
  constructor(_spec: StageSpec) {
    notImplemented('Mirror', 2)
  }

  /** The ids of the slices. */
  get slices(): readonly string[] {
    return notImplemented('Mirror.slices', 2)
  }

  /** How many events have changed this slice, or undefined when there is no such slice. */
  version(_slice: string): number | undefined {
    return notImplemented('Mirror.version', 2)
  }

  /** The slice as the page last told it, or undefined when it has not. */
  value(_slice: string): Readonly<Record<string, unknown>> | undefined {
    return notImplemented('Mirror.value', 2)
  }

  /** Takes in one event. Null when the spec does not have it. `Stage.handle` does this for you. */
  fold(_event: StageEvent): Folded | null {
    return notImplemented('Mirror.fold', 2)
  }

  /** The slice in plain lines, for the model to read. */
  read(_slice: string): string {
    return notImplemented('Mirror.read', 2)
  }
}
