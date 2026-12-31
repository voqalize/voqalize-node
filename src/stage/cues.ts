import { isListed, mustBe } from '../internal/must-be.ts'
import { log } from '../internal/logger.ts'
import { isStrayPromise } from '../internal/promises.ts'
import { pyRepr } from '../internal/py-repr.ts'
import { isPySpace, PY_SPACE, pySplit, pyStrip } from '../internal/py-space.ts'
import { SurrogateHold } from '../internal/text.ts'
import { MAX_ARGS } from './moves.ts'

/** The longest a cue may be, braces included. An opened brace that runs past it is plain text. */
export const MAX_CUE = 220
/** The longest an argument of a cue may be. */
export const MAX_ARG = 80
/** How much of the text after a cue is sent with it. */
export const AT_CHARS = 48
/** How many words must follow a cue before it is sent. */
export const RELEASE_TOKENS = 3
/** The same for a script without spaces, in characters. */
export const RELEASE_CHARS = 12
/** How much of its sentence a cue carries. */
const SENTENCE_CHARS = 160

/** What ends a sentence when a space follows, so not in "$39.99", nor yet at the end of a chunk. */
const STOPS = '.!?\u2026\u0964\u0965'
/** The full-width stops, which need no space. */
const WIDE_STOPS = '\u3002\uff01\uff1f'
const END = new RegExp(`[${STOPS}](?=[${PY_SPACE}])|[${WIDE_STOPS}]`, 'g')

/** Scripts without spaces between words: Thai, Lao, Myanmar, Khmer, kana, Chinese characters. */
const SPACELESS =
  /[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff66-\uff9f]/

const CUE = new RegExp(`^\\{[${PY_SPACE}]*([A-Za-z]{2,12})[${PY_SPACE}]*(?::(.*))?\\}$`, 's')

/** A cue as the model wrote it in a reply, before anyone looked at what the page has. */
export interface RawCue {
  /** The word it begins with. */
  readonly verb: string
  /** Its arguments, as the model wrote them. */
  readonly args: readonly string[]
  /** The words that follow it, up to `AT_CHARS` characters. Empty at the end of the reply. */
  readonly at: string
  /**
   * How many characters are spoken before it in this piece of speech. It counts code points, as Python does,
   * so an emoji is one: the text before the cue is `[...spoken].slice(0, before).join('')`.
   */
  readonly before: number
  /** Which piece of speech of the turn it is in, from 0. */
  readonly unit: number
  /** Whether your `backstop` added it, and not the model. */
  readonly auto: boolean
  /** The arguments to send instead of `args`, once someone chose them, or null. */
  readonly resolved: readonly string[] | null
  /** The sentence it is in, as far as it was said. */
  readonly sentence: string
}

/**
 * A cue that a `backstop` adds: its verb, its arguments, and, if it does not belong at the start of
 * the sentence, how many characters into it. The offset counts code points, so an emoji is one, while
 * `indexOf` and `length` count it as two:
 *
 * ```ts
 * const at = sentence.indexOf('calendar')
 * return at < 0 ? [] : [['open', ['calendar'], [...sentence.slice(0, at)].length]]
 * ```
 */
export type AutoCue =
  | readonly [verb: string, args: readonly string[]]
  | readonly [verb: string, args: readonly string[], offset: number]

/**
 * Adds cues to a sentence: called with each finished sentence, its number in the reply, and the
 * verb and arguments of the cues that the model put in it.
 */
export type AutoCues = (
  sentence: string,
  index: number,
  placed: readonly (readonly [verb: string, args: readonly string[]])[],
) => readonly AutoCue[]

/** Looks at one cue before it is sent: returns it, changed or not, or null, or nothing, to drop it. */
export type CheckCue = (cue: RawCue) => RawCue | null | void

/** The options of `CueParser`. */
export interface CueParserOptions {
  /** Adds cues to sentences that the model left without one. */
  readonly auto?: AutoCues | null | undefined
  /** Which piece of speech of the turn this is, from 0. */
  readonly unit?: number | undefined
  /** Told of a cue whose verb is not one of yours. */
  readonly onUnknown?: ((cue: RawCue) => void) | null | undefined
  /** Looks at each cue before `auto` is asked, so that a cue it drops leaves the sentence free. */
  readonly check?: CheckCue | null | undefined
}

/** A cue that was taken out of the speech, and is not sent yet. */
interface Waiting {
  readonly verb: string
  readonly args: readonly string[]
  /** Where the words after it begin. */
  readonly pos: number
  /** Which cue it is, in the order they were found. */
  readonly seq: number
  readonly auto: boolean
  resolved: readonly string[] | null
  /** Whether it was sent, or dropped by `check`. */
  gone: boolean
}

const byPlace = (a: Waiting, b: Waiting): number => a.pos - b.pos || a.seq - b.seq

/** How many of the first `length` indexes are `before` some point. All that are come first. */
function countBefore(length: number, before: (index: number) => boolean): number {
  let low = 0
  let high = length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (before(middle)) low = middle + 1
    else high = middle
  }
  return low
}

/** How many characters Python counts. */
function countChars(text: string): number {
  let count = 0
  for (const _ of text) count++
  return count
}

/**
 * What was said so far, in whole characters, because Python counts those. It keeps where the words
 * are: to look through all of the speech for every chunk and every cue takes quadratic time.
 */
class Said {
  readonly chars: string[] = []
  /** Where each word begins and ends, and how many characters all the words before it have. */
  readonly #starts: number[] = []
  readonly #ends: number[] = []
  readonly #before: number[] = []
  /** The last space, tab or new line. */
  #lastBlank = -1
  #lastSpaceless = -1

  get length(): number {
    return this.chars.length
  }

  /** Where the last word ends, 0 before the first. */
  get lastWordEnd(): number {
    return this.#ends.at(-1) ?? 0
  }

  add(text: string): void {
    for (const char of text) {
      const at = this.chars.push(char) - 1
      if (isPySpace(char)) {
        if (char === ' ' || char === '\t' || char === '\n') this.#lastBlank = at
        continue
      }
      if (SPACELESS.test(char)) this.#lastSpaceless = at
      const last = this.#ends.length - 1
      if (last >= 0 && this.#ends[last] === at) {
        this.#ends[last] = at + 1
        continue
      }
      this.#before.push(last < 0 ? 0 : this.#before[last]! + this.#ends[last]! - this.#starts[last]!)
      this.#starts.push(at)
      this.#ends.push(at + 1)
    }
  }

  slice(from: number, to: number): string {
    return this.chars.slice(from, to).join('')
  }

  /** The first word that ends after `pos`, as an index. */
  #wordAfter(pos: number): number {
    return countBefore(this.#ends.length, (i) => this.#ends[i]! <= pos)
  }

  /** `pos`, or the start of the word that the character before it is in. */
  wordStart(pos: number): number {
    return Math.min(pos, this.#starts[this.#wordAfter(pos - 1)] ?? pos)
  }

  /** The first character from `pos` that is no space. */
  firstLetter(pos: number): number {
    return Math.max(pos, this.#starts[this.#wordAfter(pos)] ?? pos)
  }

  /** Whether enough follows `pos` for a cue there to be sent. */
  isEnoughAfter(pos: number): boolean {
    const first = this.#wordAfter(pos)
    const last = this.#ends.length - 1
    // The last word may still grow.
    const whole = last - first + (this.lastWordEnd < this.length ? 1 : 0)
    if (whole >= RELEASE_TOKENS) return true
    if (this.#lastSpaceless < pos) return false
    const all = this.#before[last]! + this.#ends[last]! - this.#starts[last]!
    const before = this.#before[first]! + Math.max(0, pos - this.#starts[first]!)
    return all - before >= RELEASE_CHARS
  }

  /** The words between two places with one space between them, at most `limit` characters. */
  words(from: number, to: number, limit: number): string[] {
    const out: string[] = []
    for (let i = this.#wordAfter(from); out.length < limit && i < this.#ends.length; i++) {
      const start = Math.max(from, this.#starts[i]!)
      if (start >= to) break
      if (out.length > 0) out.push(' ')
      out.push(...this.chars.slice(start, Math.min(to, this.#ends[i]!, start + limit)))
    }
    return out.slice(0, limit)
  }

  /** The words that follow `pos`, cut to `AT_CHARS`, between two words if there is a space. */
  after(pos: number, final: boolean): string {
    const isOpen = !final && this.#lastSpaceless < pos && this.lastWordEnd === this.length
    // The last word may still grow, so it is left out.
    const words = this.words(pos, isOpen ? this.#lastBlank : this.length, AT_CHARS + 1)
    if (words.length <= AT_CHARS) return words.join('')
    const space = words.lastIndexOf(' ')
    return words.slice(0, space >= 0 ? space : AT_CHARS).join('')
  }
}

/** The verb and arguments of a cue, or null when what is in the braces is none. */
function parse(body: string): [verb: string, args: readonly string[]] | null {
  const found = CUE.exec(body)
  if (found === null) return null
  const verb = found[1]!.toLowerCase()
  const raw = found[2]
  if (raw === undefined) return [verb, Object.freeze([])]
  if (/[\n\r]/.test(raw)) return null
  const args = raw.split('|').map((arg) => pySplit(arg).join(' '))
  if (args.length > MAX_ARGS || args.some((arg) => arg === '' || countChars(arg) > MAX_ARG)) return null
  return [verb, Object.freeze(args)]
}

/**
 * Takes the cues out of one piece of speech while the model writes it. `Stage.cued` does this for
 * you.
 *
 * A cue comes back once `RELEASE_TOKENS` whole words have followed it, or `RELEASE_CHARS` characters
 * of a script without spaces, or at `flush`. With `auto`, it also waits for the end of its sentence,
 * because a cue that `auto` adds at the start of the sentence goes first.
 *
 * What `auto`, `check` or `onUnknown` throws comes out of `feed` or `flush`.
 */
export class CueParser {
  readonly #verbs: ReadonlySet<string>
  readonly #auto: AutoCues | null
  readonly #unit: number
  readonly #onUnknown: ((cue: RawCue) => void) | null
  readonly #check: CheckCue | null
  readonly #said = new Said()
  readonly #hold = new SurrogateHold()
  /** A brace that is still open, and what follows it. */
  #pending = ''
  /** The model's cues, in the order they were found, or by place once `#release` has sorted them. */
  #placed: Waiting[] = []
  #isSorted = true
  /** The cues that `auto` added, always by place. */
  readonly #added: Waiting[] = []
  #seq = 0
  /** Where the next sentence starts, and how many came before it. */
  #sentenceFrom = 0
  #sentences = 0
  /** Up to where no sentence ends. */
  #searched = 0
  /** Where each finished sentence ends. */
  readonly #ends: number[] = []

  constructor(verbs: Iterable<string>, options: CueParserOptions = {}) {
    mustBe(isListed(verbs) || typeof verbs === 'string', 'CueParser: the verbs', 'a list or a set of words')
    this.#verbs = new Set(verbs)
    this.#auto = options.auto ?? null
    this.#unit = options.unit ?? 0
    this.#onUnknown = options.onUnknown ?? null
    this.#check = options.check ?? null
  }

  /** Takes the next text. Gives the part to speak, and the cues that are ready. */
  feed(chunk: string): [text: string, cues: RawCue[]] {
    // Otherwise the voice would say "undefined".
    if (typeof chunk !== 'string') throw new TypeError('CueParser.feed: the chunk must be text')
    const text = this.#pending + this.#hold.push(chunk)
    this.#pending = ''
    const out: string[] = []
    let outLength = 0
    let last: string | undefined
    const say = (piece: string): void => {
      if (piece === '') return
      out.push(piece)
      outLength += countChars(piece)
      last = piece.at(-1)
    }
    let i = 0
    while (i < text.length) {
      // After a space and a cue that was taken out, the next space would be a second one.
      const before = last ?? this.#said.chars.at(-1)
      if (before === ' ' || before === '\t') while (text[i] === ' ' || text[i] === '\t') i++
      const start = text.indexOf('{', i)
      if (start < 0) {
        say(text.slice(i))
        break
      }
      say(text.slice(i, start))
      const end = text.indexOf('}', start)
      if (end < 0) {
        const open = text.slice(start)
        // Never closed, so not a cue: all but the brace is spoken.
        if (countChars(open) > MAX_CUE) say(open.slice(1))
        else this.#pending = open
        break
      }
      const body = text.slice(start, end + 1)
      const cue = parse(body)
      if (cue !== null) {
        const [verb, args] = cue
        // Read here, not before the loop: `onUnknown` may feed this parser too.
        const pos = this.#said.length + outLength
        if (this.#verbs.has(verb)) this.#place(verb, args, pos)
        else this.#tellUnknown(body, verb, args, pos)
      }
      // Anything else in braces is not for the voice either.
      i = end + 1
    }
    const spoken = out.join('')
    this.#said.add(spoken)
    this.#complete(false)
    return [spoken, this.#release(false)]
  }

  /** The end of the speech: gives what was held back, and the cues still waiting. */
  flush(): [text: string, cues: RawCue[]] {
    const rest = (this.#pending + this.#hold.flush()).replace(/^\{+/, '')
    this.#pending = ''
    this.#said.add(rest)
    this.#complete(true)
    return [rest, this.#release(true)]
  }

  #tellUnknown(body: string, verb: string, args: readonly string[], pos: number): void {
    log.debug(`stage: ${pyRepr(body)} is not a move of this brain; dropped`)
    const onUnknown = this.#onUnknown
    if (onUnknown === null) return
    // Nobody waits for it. An async function is allowed here, and its failure is logged.
    isStrayPromise(onUnknown(this.#raw(verb, args, '', pos, false, null, '')), 'CueParser: onUnknown')
  }

  #raw(
    verb: string, args: readonly string[], at: string, before: number, auto: boolean,
    resolved: readonly string[] | null, sentence: string,
  ): RawCue {
    return Object.freeze({ verb, args, at, before, unit: this.#unit, auto, resolved, sentence })
  }

  #wait(verb: string, args: readonly string[], pos: number, auto: boolean): Waiting {
    return { verb, args, pos, seq: this.#seq++, auto, resolved: null, gone: false }
  }

  #place(verb: string, args: readonly string[], pos: number): void {
    // Not in order when a callback threw, so that a text was lost, or when one fed this parser.
    if (pos < (this.#placed.at(-1)?.pos ?? 0)) this.#isSorted = false
    this.#placed.push(this.#wait(verb, args, pos, false))
  }

  /** Where the first sentence from `#sentenceFrom` on ends, or -1. */
  #nextEnd(): number {
    const { chars } = this.#said
    for (let i = Math.max(this.#searched, this.#sentenceFrom); i < chars.length; i++) {
      this.#searched = i
      if (WIDE_STOPS.includes(chars[i]!)) return i + 1
      // At the end of a chunk, only the next one tells whether a space follows.
      if (STOPS.includes(chars[i]!) && isPySpace(chars[i + 1] ?? '')) return i + 1
    }
    return -1
  }

  /** Offers each sentence that was finished since the last call to `auto`. */
  #complete(final: boolean): void {
    for (;;) {
      let end = this.#nextEnd()
      if (end < 0) {
        if (!final || this.#said.lastWordEnd <= this.#sentenceFrom) return
        end = this.#said.length
      }
      const start = this.#sentenceFrom
      this.#sentenceFrom = end
      this.#ends.push(end)
      if (this.#auto !== null) this.#backstop(this.#auto, start, end)
      this.#sentences++
    }
  }

  /** The model's cues between two places. */
  #placedIn(start: number, end: number): Waiting[] {
    const all = this.#placed
    if (!this.#isSorted) return all.filter((cue) => !cue.gone && start <= cue.pos && cue.pos < end)
    const from = countBefore(all.length, (i) => all[i]!.pos < start)
    const to = countBefore(all.length, (i) => all[i]!.pos < end)
    return all.slice(from, to).filter((cue) => !cue.gone)
  }

  /** Settles the model's cues in one finished sentence, then asks `auto` for more. */
  #backstop(auto: AutoCues, start: number, end: number): void {
    let mine = this.#placedIn(start, end)
    if (this.#check !== null) {
      for (const cue of mine) this.#settle(this.#check, cue)
      mine = mine.filter((cue) => !cue.gone)
    }
    const placed = mine.sort(byPlace).map(({ verb, args, resolved }) => Object.freeze([verb, resolved ?? args] as const))
    const text = pyStrip(this.#said.slice(start, end))
    const length = countChars(text)
    const first = this.#said.firstLetter(start)
    const shown = pyRepr(this.#said.slice(first, first + Math.min(length, SENTENCE_CHARS)))
    const added = auto(text, this.#sentences, Object.freeze(placed))
    if (isStrayPromise(added, 'CueParser: auto')) throw new TypeError('CueParser: auto must return the cues, not a promise of them')
    if (!added || added.length === 0) {
      const why = placed.length > 0 ? `the model placed ${placed.map(([verb]) => verb).join(', ')}` : 'nothing fits'
      log.debug(`stage: backstop sentence ${this.#sentences}: none (${why}) ${shown}`)
      return
    }
    for (const cue of added) {
      const [verb, given] = cue
      if (!this.#verbs.has(verb)) {
        // No text of the call is in this one, so it keeps Python's level.
        log.info(`stage: backstop cue ${pyRepr(String(verb))} is not a move; dropped`)
        continue
      }
      const args = [...given]
      if (args.some((arg) => typeof arg !== 'string')) throw new TypeError('CueParser: the arguments of a cue must be text')
      const pos = cue.length === 3 ? this.#offsetIn(first, length, cue[2]) : first
      log.debug(`stage: backstop sentence ${this.#sentences}: added {${verb}: ${args.join(' | ')}} at ${pos - first} ${shown}`)
      const waiting = this.#wait(verb, Object.freeze(args), pos, true)
      this.#added.splice(countBefore(this.#added.length, (i) => this.#added[i]!.pos <= pos), 0, waiting)
    }
  }

  #settle(check: CheckCue, cue: Waiting): void {
    const { verb, args, pos } = cue
    const got = check(this.#raw(verb, args, this.#said.after(pos, false), pos, false, null, this.#sentenceAt(pos)))
    if (isStrayPromise(got, 'CueParser: check')) throw new TypeError('CueParser: check must return the cue, not a promise of it')
    if (got) {
      cue.resolved = Object.freeze([...(got.resolved ?? got.args)])
      return
    }
    // `check` fed or flushed this parser. Python fails here too.
    if (cue.gone) throw new Error('CueParser: check dropped a cue that was already sent')
    cue.gone = true
  }

  /** The start of the word at `offset` of a sentence. An offset outside it is moved to its ends. */
  #offsetIn(first: number, length: number, offset: number): number {
    if (typeof offset !== 'number') throw new TypeError('CueParser: the offset of a cue must be a number')
    // Python's min and max make 0 of NaN.
    const at = Number.isNaN(offset) ? 0 : Math.max(0, Math.min(offset, length))
    if (!Number.isInteger(at)) throw new TypeError('CueParser: the offset of a cue must be a whole number')
    return at === 0 ? first : Math.max(first, this.#said.wordStart(first + at))
  }

  /** The sentence around `pos`, as far as it was said. */
  #sentenceAt(pos: number): string {
    const next = countBefore(this.#ends.length, (i) => this.#ends[i]! <= pos)
    return this.#said.words(this.#ends[next - 1] ?? 0, this.#ends[next] ?? this.#said.length, SENTENCE_CHARS).join('')
  }

  #isReady(pos: number): boolean {
    // The sentence is not finished: `auto` may still add a cue at its start, which goes first.
    if (this.#auto !== null && pos >= this.#sentenceFrom) return false
    return this.#said.isEnoughAfter(pos)
  }

  /** The cues that can be sent, by place, up to the first that cannot. */
  #release(final: boolean): RawCue[] {
    if (!this.#isSorted) this.#placed.sort(byPlace)
    this.#isSorted = true
    const done: RawCue[] = []
    let placed = 0
    let added = 0
    for (;;) {
      while (this.#placed[placed]?.gone) placed++
      const model = this.#placed[placed]
      const auto = this.#added[added]
      const isModel = model !== undefined && (auto === undefined || byPlace(model, auto) < 0)
      const next = isModel ? model : auto
      if (next === undefined || !(final || this.#isReady(next.pos))) break
      if (isModel) placed++
      else added++
      next.gone = true
      const at = this.#said.after(next.pos, final)
      done.push(this.#raw(next.verb, next.args, at, next.pos, next.auto, next.resolved, this.#sentenceAt(next.pos)))
    }
    this.#placed.splice(0, placed)
    this.#added.splice(0, added)
    return done
  }
}

/** The text cut into its sentences and lines. */
export function sentences(text: string): string[] {
  const out: string[] = []
  for (const line of text.split('\n')) {
    let start = 0
    for (const { 0: end, index } of line.matchAll(END)) {
      out.push(line.slice(start, index + end.length))
      start = index + end.length
    }
    out.push(line.slice(start))
  }
  return out.map(pyStrip).filter((sentence) => sentence !== '')
}
