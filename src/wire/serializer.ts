import { notImplemented } from '../internal/not-implemented.ts'
import type { Frame } from './frames.ts'

/** Turns frames into the bytes of the wire, and back. It keeps no state: one is enough. */
export class WireSerializer {
  /**
   * The bytes of a frame. Throws `UnsupportedFrameError` for a value that is not a frame, and
   * `MalformedFrameError` for a frame that holds something the wire cannot carry.
   */
  serialize(_frame: Frame): Uint8Array {
    return notImplemented('WireSerializer.serialize', 1)
  }

  /** The frame in these bytes. Throws `MalformedFrameError` when they are not a frame it knows. */
  deserialize(_data: Uint8Array): Frame {
    return notImplemented('WireSerializer.deserialize', 1)
  }

  /**
   * The same, but null for a kind of frame this version does not know, so that a newer Voqalize can
   * add one. Bytes that are no frame at all still throw.
   */
  deserializeMessage(_data: Uint8Array): Frame | null {
    return notImplemented('WireSerializer.deserializeMessage', 1)
  }
}
