import type { Frame, SpeechChunkFrame } from '../wire/frames.ts'
import { notImplemented } from './not-implemented.ts'

export const DEFAULT_BULK_MAX = 256
/** A tripwire: more than this many control frames waiting is a bug, and throws. */
export const DEFAULT_PRIORITY_MAX = 32

/**
 * The frames that wait in one direction: a priority lane that goes ahead (`isPriority`), and an
 * ordinary lane that, when full, drops the new frame if it may be dropped (`isDroppable`) and
 * queues it otherwise.
 */
export class Lanes {
  constructor(_options: {
    readonly priorityMax: number
    readonly bulkMax: number
    readonly label: 'inbound' | 'outbound'
  }) {
    notImplemented('Lanes', 1)
  }

  /** Queues a frame. False: it was dropped. */
  put(_frame: Frame): boolean {
    return notImplemented('Lanes.put', 1)
  }

  /** The next frame, or null when none waits. */
  pop(): Frame | null {
    return notImplemented('Lanes.pop', 1)
  }

  /** Takes the waiting chunks of these pieces of speech out, and gives them in order. */
  removeChunks(_speechIds: ReadonlySet<bigint>): readonly SpeechChunkFrame[] {
    return notImplemented('Lanes.removeChunks', 1)
  }

  /** How many frames wait in both lanes. */
  get depth(): number {
    return notImplemented('Lanes.depth', 1)
  }
}
