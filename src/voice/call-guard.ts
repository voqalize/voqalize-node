/**
 * The guard against a function call that the model wrote as text: it must never be spoken. Python has it
 * in `voice.py`, as `_looks_like_call`, `_tail_start`, `_may_open_spoken_call` and in `_Unit`.
 */
import { casefold } from '../internal/py-fold.ts'
import { isWordChar, PY_SPACE, pyStripStart, WORD } from '../internal/py-space.ts'

/** The keys that name a call inside a JSON object. A Stage verb may not be one of them. */
export const CALL_KEYS: ReadonlySet<string> = new Set([
  'name', 'function', 'tool', 'call', 'args', 'arguments', 'action', 'parameters',
])

/** How a call written as text begins. No ordinary speech opens with one of these. */
const HEADS = [
  '```', 'tool_call', 'tool_code', 'tool_use', 'certain_tool_call', 'function_call', 'functions.', 'default_api',
  'print(default_api',
]
/** An object, a list, a tag or a quote: its first key says whether it is a call. */
const WRAPPERS = '{[<"\''
const WRAPPED = /^[{[<"' \t\r\n]+/
const IDENTIFIER = /^[a-z_][a-z0-9_]*/

/**
 * How a call begins after speech has begun. Fewer than `HEADS`: a sentence may well say "tool call", and to
 * cut it there would silence real speech.
 */
const SPOKEN_HEADS = [
  '```', '<tool_call', '<tool_code', '<function_call', 'certain_tool_call', 'default_api:', 'default_api.',
]
/** The `iu` flags take the letters that Python takes for each other, but for two: the dotless i and the dotted I. */
const anyCase = (words: string): string => words.replaceAll('i', '[i\u0131\u0130]')
const SPOKEN_CALL = new RegExp(
  `\`\`\`|<(?:${anyCase('tool_call|tool_code|function_call')})`
  + `|(?<![${WORD}])(?:${anyCase('certain_tool_call')}|${anyCase('default_api')}[:.])`
  + `|\\{[${PY_SPACE}]*["'](?:${anyCase([...CALL_KEYS].join('|'))})["'][${PY_SPACE}]*:`,
  'giu',
)
/** What could still become `{"name":`: the brace, the quote, and a part of a key, maybe with its closing quote. */
const JSON_OPENING = new RegExp(
  `^\\{[${PY_SPACE}]*(?:(?<quote>["'])(?<key>[a-z]*)(?<closed>\\k<quote>[${PY_SPACE}]*)?)?$`, 'i',
)
/** Where a held end of the text can begin. No letter of another script is here, so speech in those is never held. */
const TAIL_STARTS = new Set('`<{cCdD')
/** How many characters at the end of the text can be held. */
const TAIL_SCAN = 64

/** Whether a reply that begins with `text` is a call written as text. Null: the next piece decides. */
export function looksLikeCall(text: string): boolean | null {
  return verdict(casefold(pyStripStart(text)))
}

/** `looksLikeCall` for text that is folded and does not begin with a space. */
function verdict(text: string): boolean | null {
  if (text === '') return null
  if (startsWithHead(text)) return true
  if (HEADS.some((head) => head.startsWith(text))) return null
  const isWrapped = WRAPPERS.includes(text[0]!)
  const inside = isWrapped ? text.replace(WRAPPED, '') : text
  if (inside === '') return null
  if (startsWithHead(inside)) return true
  const word = IDENTIFIER.exec(inside)?.[0]
  if (word === undefined) return false
  // `read_screen(`, `open_itinerary:`. Nobody says an underscore.
  if (word.includes('_')) return true
  if (!isWrapped) return false
  if (word === inside) return null
  return CALL_KEYS.has(word) && '"\':'.includes(inside[word.length]!)
}

const startsWithHead = (text: string): boolean => HEADS.some((head) => text.startsWith(head))

/**
 * An opening that is not decided yet, without what cannot matter any more. A model that writes nothing but
 * spaces or braces for a long time would otherwise have all of it read again with every piece.
 */
function shortened(opening: string): string {
  if (opening === '' || !WRAPPERS.includes(opening[0]!)) return opening
  // Longer than any key and any head, so the end of a long word never makes it one.
  return opening[0]! + opening.replace(WRAPPED, '').slice(0, TAIL_SCAN)
}

/** Where a call written as text begins, at or after `from`, in the middle of speech; -1 when none does. */
export function findSpokenCall(text: string, from = 0): number {
  SPOKEN_CALL.lastIndex = from
  return SPOKEN_CALL.exec(text)?.index ?? -1
}

/**
 * Where, at or after `from`, the end of the text could still become a call; the length of the text when it
 * cannot. A head that begins with a letter counts only where a word begins.
 */
export function tailStart(text: string, from: number): number {
  // Python counts whole characters here. That is the same: nothing that can become a call has one of two units.
  for (let i = Math.max(text.length - TAIL_SCAN, from); i < text.length; i++) {
    const char = text[i]!
    if (!TAIL_STARTS.has(char)) continue
    if (/[cd]/i.test(char) && isWordChar(charBefore(text, i))) continue
    if (mayOpenSpokenCall(text.slice(i))) return i
  }
  return text.length
}

/** Whether the next piece could make this what `findSpokenCall` finds. */
function mayOpenSpokenCall(text: string): boolean {
  const lower = text.toLowerCase()
  if (SPOKEN_HEADS.some((head) => head.startsWith(lower))) return true
  const opening = JSON_OPENING.exec(text)?.groups
  if (opening === undefined) return false
  if (opening['key'] === undefined) return true
  const key = opening['key'].toLowerCase()
  return opening['closed'] === undefined ? [...CALL_KEYS].some((each) => each.startsWith(key)) : CALL_KEYS.has(key)
}

/** The whole character that ends at `end`; empty at the start of the text. */
function charBefore(text: string, end: number): string {
  if (end === 0) return ''
  const pair = text.slice(Math.max(end - 2, 0), end)
  return pair.codePointAt(0)! > 0xffff ? pair : text[end - 1]!
}

/** Watches the text of one answer of the model, and lets through what is speech. */
export class SpeechGuard {
  /** Text not spoken yet, because the opening is not decided. */
  #held: string[] = []
  /** The same, folded and shortened. */
  #opening = ''
  /** The end of the speech so far that could still become a call. Never longer than `TAIL_SCAN`. */
  #tail = ''
  /** The last character that was let through: a call begins where a word does. */
  #before = ''
  #leaked: boolean | null = null
  readonly #said: string[] = []

  /** Whether it is a call written as text, from its opening or from some point on. Null: not known yet. */
  get leaked(): boolean | null {
    return this.#leaked
  }

  /** Every piece let through, in order. */
  get said(): readonly string[] {
    return this.#said
  }

  /**
   * Takes the next text and gives what may be spoken now. Until the opening is decided it is held; after
   * that each piece goes out at once, but for an end that could be the start of a call.
   */
  release(text: string): string[] {
    if (this.#leaked === true) return []
    if (this.#leaked === false) return this.#scan(text)
    this.#held.push(text)
    const opening = pyStripStart(this.#opening + casefold(text))
    this.#leaked = verdict(opening)
    this.#opening = this.#leaked === null ? shortened(opening) : ''
    return this.#leaked === false ? this.#scanHeld() : []
  }

  /**
   * The answer is over: gives the held text that turned out to be speech. An answer that ended malformed
   * says nothing more.
   */
  settle({ malformed }: { readonly malformed: boolean }): string[] {
    if (malformed && this.#leaked === null) this.#leaked = true
    let out: string[] = []
    if (this.#leaked === null) {
      this.#leaked = false
      out = this.#scanHeld()
    }
    if (this.#tail !== '' && !this.#leaked && !malformed) {
      out.push(this.#tail)
      this.#said.push(this.#tail)
      this.#before = charBefore(this.#tail, this.#tail.length)
    }
    this.#tail = ''
    return out
  }

  #scanHeld(): string[] {
    const pieces = this.#held
    this.#held = []
    return pieces.flatMap((piece) => this.#scan(piece))
  }

  /** What may be spoken of `text`. The pieces stay as they came: first the old end, then the new piece. */
  #scan(text: string): string[] {
    if (this.#leaked === true) return []
    const start = this.#before.length
    const split = start + this.#tail.length
    const full = this.#before + this.#tail + text
    let end = findSpokenCall(full, start)
    if (end === -1) {
      end = tailStart(full, start)
      this.#tail = full.slice(end)
    } else {
      this.#leaked = true
      this.#tail = ''
    }
    this.#before = charBefore(full, end)
    const out = [full.slice(start, Math.min(end, split)), full.slice(split, end)].filter((piece) => piece !== '')
    this.#said.push(...out)
    return out
  }
}
