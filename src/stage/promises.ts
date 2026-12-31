/**
 * Hears a promise in one sentence of a reply. It is one of a move's claims, a phrase written out for it, or it
 * has the shape of a promise about one of the move's objects: a first person ("I'll", "voy a"), a verb, and a
 * few words on the thing. Everything is compared as whole words after `fold`.
 *
 * A question is not looked at here: the caller leaves it out.
 */
import { tokens } from './labels.ts'

/** How many words a `*` in a claim may stand for, and how many may stand between a promise's verb and its thing. */
export const CLAIM_GAP = 3
/** The verb of a promise is one of this many words after its beginning: "I'll just quickly open". */
export const VERB_REACH = 3

const CLITICS = '(?:me|te|se|lo|la|le|los|las|les|nos)*'
/** How a promise begins, and the form of the verb behind it. The order counts: the first that has a verb is taken. */
const LEADS: readonly { readonly words: readonly string[]; readonly verb: RegExp }[] = [
  [
    /^/, "i'll", 'i will', 'let me', "i'm going to", 'i am going to', "i'm about to", 'i am about to', "we'll", "let's",
  ] as const,
  [/^[a-z]{2,}ing$/, "i'm", 'i am', "we're"] as const,
  [
    new RegExp(`^[a-z]{2,}(?:ar|er|ir)${CLITICS}$`),
    'voy a', 'vamos a', 'dejame', 'permiteme', 'deja que', 'ahora mismo voy a',
  ] as const,
  [new RegExp(`^[a-z]{2,}(?:ando|iendo|yendo)${CLITICS}$`), 'estoy', 'estamos'] as const,
].flatMap(([verb, ...leads]) => leads.map((lead) => ({ words: lead.split(' '), verb })))

/** Spanish verbs that are the promise by themselves: "te abro el calendario". */
const SPANISH_VERBS = new Set([
  'abro', 'muestro', 'enseno', 'busco', 'reviso', 'consulto', 'compruebo', 'verifico', 'miro', 'cargo', 'pongo',
  'selecciono', 'elijo', 'escojo', 'marco', 'preparo', 'lleno', 'relleno', 'completo', 'envio', 'mando', 'agrego',
  'anado', 'traigo', 'saco',
])
/** Turns a promise into its opposite. */
const NOT = new Set(['not', 'never', 'no', 'nunca', 'jamas', "won't", "can't", 'cannot'])
/** Before a promise, makes it a condition: an offer. */
const IF = new Set(['if', 'when', 'whenever', 'cuando'])
/** What follows a "si" that is "if". After the fold, "sí" is the same word. */
const AFTER_SI = new Set(['quieres', 'quiere', 'prefieres', 'prefiere', 'deseas', 'desea', 'te', 'le', 'me', 'lo', 'la'])

/** Whether the sentence says this claim, as whole words. */
export function claimIn(claim: string, sentence: string): boolean {
  const words = tokens(sentence)
  // Every place where the parts read so far can end. Trying each gap in turn would take 4 to the number of stars.
  let ends = new Set(words.keys())
  for (const [index, part] of claim.split('*').map(tokens).entries()) {
    const starts = index === 0 ? ends : new Set([...ends].flatMap((end) => gapsFrom(end)))
    ends = new Set([...starts].filter((at) => startsAt(words, at, part)).map((at) => at + part.length))
  }
  return ends.size > 0
}

const gapsFrom = (end: number): number[] => Array.from({ length: CLAIM_GAP + 1 }, (_, gap) => end + gap)

const startsAt = (words: readonly string[], at: number, part: readonly string[]): boolean =>
  part.every((word, i) => words[at + i] === word)

/**
 * The words with which the sentence promises to act on one of these things ("I'll open the
 * calendar"), or null. A condition and a "not" promise nothing. A question is heard like any other
 * sentence: leave it out yourself, as `Stage` does. English and Spanish.
 */
export function promiseIn(objects: readonly string[], sentence: string): string | null {
  const words = tokens(sentence)
  const wanted = objects.map(tokens).filter((object) => object.length > 0)
  if (wanted.length === 0) return null
  for (let i = 0; i < words.length; i++) {
    if (i > 0 && isCondition(words, i - 1)) return null
    if (i > 0 && NOT.has(words[i - 1]!)) continue
    for (const verb of verbsAt(words, i)) {
      for (let at = verb + 1; at < Math.min(verb + 2 + CLAIM_GAP, words.length); at++) {
        const object = wanted.find((each) => isObjectAt(words, at, each))
        if (object !== undefined) return words.slice(verb, at + object.length).join(' ')
      }
    }
  }
  return null
}

/** Whether the word at `last` completes a condition: "if", or "si" with the word that makes it one. */
function isCondition(words: readonly string[], last: number): boolean {
  return IF.has(words[last]!) || (words[last - 1] === 'si' && AFTER_SI.has(words[last]!))
}

/** Where the verb can be of a promise that begins at `at`. */
function verbsAt(words: readonly string[], at: number): number[] {
  if (SPANISH_VERBS.has(words[at]!)) return [at]
  for (const lead of LEADS) {
    if (!startsAt(words, at, lead.words)) continue
    const from = at + lead.words.length
    const near = words.slice(from, from + VERB_REACH)
    const not = near.findIndex((word) => NOT.has(word))
    const verbs = (not === -1 ? near : near.slice(0, not)).flatMap((word, i) => (lead.verb.test(word) ? [from + i] : []))
    if (verbs.length > 0) return verbs
  }
  return []
}

/** Whether the object stands at `at`, its last word maybe in the plural. "rooms" does not name one "room". */
function isObjectAt(words: readonly string[], at: number, object: readonly string[]): boolean {
  const last = object[object.length - 1]!
  const said = words[at + object.length - 1]
  if (said === undefined || !startsAt(words, at, object.slice(0, -1))) return false
  return said === last || said === `${last}s` || said === `${last}es` || (last.endsWith('y') && said === `${last.slice(0, -1)}ies`)
}
