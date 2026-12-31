/** What went wrong with a request, without what was said in it. */
import type { GoogleGenAI } from '@google/genai'
import { attempt, isAbortError } from '../internal/safe-text.ts'
import { packageError } from '../voice/package-error.ts'

/** An error of `@google/genai` that may be logged at ERROR: its name, its status and its code. */
export function requestError(error: unknown, client: GoogleGenAI): Error {
  return packageError(error, {
    provider: 'Gemini',
    key: attempt(() => (client as unknown as { apiKey?: unknown }).apiKey, undefined),
    // The turn was not cut, so it was the package that stopped.
    timedOut: isAbortError(error),
    // The API's own code is only in the text.
    code: attempt(() => /"status":\s*"([A-Z_]{1,40})"/.exec(String((error as { message?: unknown }).message))?.[1], undefined),
  })
}
