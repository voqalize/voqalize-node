/**
 * Keeps an emoji that a model split over two chunks whole. A chunk that ends in the first half of a
 * surrogate pair is given back without it, and the half goes in front of the next chunk. One per
 * piece of speech.
 *
 * A half that never gets its other half comes out as U+FFFD, which is what the wire makes of it.
 * What `push` and `flush` give is therefore exactly what Voqalize reads: count that as `generated`.
 */
export class SurrogateHold {
  #held = ''

  /** The text to send now, maybe empty. */
  push(text: string): string {
    const all = this.#held + text
    const split = /[\ud800-\udbff]$/.test(all) ? all.length - 1 : all.length
    this.#held = all.slice(split)
    return all.slice(0, split).toWellFormed()
  }

  /** The end of the speech: lets go of what is held, maybe nothing. Send it before the `SpeechEnd`. */
  flush(): string {
    const last = this.#held
    this.#held = ''
    return last.toWellFormed()
  }
}
