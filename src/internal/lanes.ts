import { isDroppable, isPriority, type Frame, type SpeechChunkFrame } from '../wire/frames.ts'

export const DEFAULT_BULK_MAX = 256
/** A tripwire: more than this many control frames waiting is a bug, and throws. */
export const DEFAULT_PRIORITY_MAX = 32

/**
 * The frames that wait in one direction: a priority lane that goes ahead (`isPriority`), and an
 * ordinary lane that, when full, drops the new frame if it may be dropped (`isDroppable`) and
 * queues it otherwise.
 */
export class Lanes {
  readonly #priorityMax: number
  readonly #bulkMax: number
  readonly #label: string
  #priority: Frame[] = []
  #bulk: Frame[] = []

  constructor(options: {
    readonly priorityMax: number
    readonly bulkMax: number
    readonly label: 'inbound' | 'outbound'
  }) {
    this.#priorityMax = options.priorityMax
    this.#bulkMax = options.bulkMax
    this.#label = options.label
  }

  /** Queues a frame. False: it was dropped. */
  put(frame: Frame): boolean {
    if (isPriority(frame)) {
      if (this.#priority.length >= this.#priorityMax) {
        throw new Error(`${this.#label} priority lane overflow at ${this.#priorityMax} — bug`)
      }
      this.#priority.push(frame)
      return true
    }
    if (this.#bulk.length >= this.#bulkMax && isDroppable(frame)) return false
    this.#bulk.push(frame)
    return true
  }

  /** The next frame, or null when none waits. */
  pop(): Frame | null {
    return this.#priority.shift() ?? this.#bulk.shift() ?? null
  }

  /** Takes the waiting chunks of these pieces of speech out, and gives them in order. */
  removeChunks(speechIds: ReadonlySet<bigint>): readonly SpeechChunkFrame[] {
    const removed: SpeechChunkFrame[] = []
    this.#bulk = this.#bulk.filter((frame) => {
      if (frame.frame !== 'SpeechChunkFrame' || !speechIds.has(frame.speechId)) return true
      removed.push(frame)
      return false
    })
    return removed
  }

  /** Takes everything out, in the order in which it would have left. */
  clear(): readonly Frame[] {
    const left = [...this.#priority, ...this.#bulk]
    this.#priority = []
    this.#bulk = []
    return left
  }

  /** How many frames wait in both lanes. */
  get depth(): number {
    return this.#priority.length + this.#bulk.length
  }
}
