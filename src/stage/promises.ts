import { notImplemented } from '../internal/not-implemented.ts'

/** How many words a `*` in a claim may stand for. */
export const CLAIM_GAP = 3
/** How many words may stand between the verb of a promise and the thing it is about. */
export const VERB_REACH = 3

/** Whether the sentence says this claim, as whole words. */
export function claimIn(_claim: string, _sentence: string): boolean {
  return notImplemented('claimIn', 2)
}

/**
 * The words with which the sentence promises to act on one of these things ("I'll open the
 * calendar"), or null. A question, a condition and a "not" promise nothing. English and Spanish.
 */
export function promiseIn(_objects: readonly string[], _sentence: string): string | null {
  return notImplemented('promiseIn', 2)
}
