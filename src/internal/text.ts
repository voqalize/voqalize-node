import { notImplemented } from './not-implemented.ts'

/**
 * Keeps an emoji that a model split over two chunks whole. A chunk that ends in the first half of a
 * surrogate pair is given back without it; the half goes in front of the next chunk. One per piece
 * of speech. A half that never gets its other half is dropped at the end, as nothing can say it.
 */
export class SurrogateHold {
  /** The text to send now, maybe empty. */
  push(_text: string): string {
    return notImplemented('SurrogateHold.push', 1)
  }
}
