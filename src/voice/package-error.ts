/** What went wrong with a request to a model, without what was said in it. Both ready-made brains use it. */
import { errorText, log } from '../internal/logger.ts'
import { attempt } from '../internal/safe-text.ts'

export interface PackageErrorFrom {
  /** Whom the package asks: `Gemini`. */
  readonly provider: string
  /** The caller's key, which the package may quote. */
  readonly key: unknown
  /** Whether the package stopped by itself: its timeout, or a client of the developer's own. */
  readonly timedOut: boolean
  /** A code that only this package puts where it does. */
  readonly code?: unknown
  /** What failed, for the text. The request by default. */
  readonly what?: string | undefined
}

/**
 * An error of a model's package that may be logged at ERROR, where a failed turn goes. The package's own may quote
 * the request, the API's answer, a piece of the stream with the model's words, or a header with the key. So its text
 * goes to DEBUG, without the key, and only its name, its status and its code go on. Not as a `cause` either, whose
 * text is logged too.
 */
export function packageError(error: unknown, { provider, key, timedOut, code, what = `the request to ${provider}` }: PackageErrorFrom): Error {
  const text = errorText(error)
  log.debug(`${provider.toLowerCase()}: the request failed: ${typeof key === 'string' && key !== '' ? text.replaceAll(key, '***') : text}`)
  const found = codeOf(error, code)
  // The package calls it a timeout too when Node's `fetch` gave up, which has limits of its own: then the code says which.
  if (timedOut && found === '') return named('TimeoutError', `the request to ${provider} was stopped: it took longer than the timeout of the client`)
  const status = attempt(() => (error as { status?: unknown }).status, undefined)
  const reason = [typeof status === 'number' ? String(status) : '', found].filter((part) => part !== '').join(' ')
  const more = `${what} failed${reason === '' ? '' : `: ${reason}`}. What it said is logged at DEBUG`
  return Object.assign(named(classOf(error), more), typeof status === 'number' ? { status } : {})
}

const named = (name: string, message: string): Error => Object.assign(new Error(message), { name })

/** `ApiError`: its name, or that of its class where the package gives its errors no name. */
export function classOf(error: unknown): string {
  return attempt(() => {
    if (!(error instanceof Error)) return 'Error'
    return error.name === 'Error' ? error.constructor.name : error.name
  }, 'Error')
}

/** `RESOURCE_EXHAUSTED` from an API, or `ECONNREFUSED` from the network: a code, and never more of a text. */
function codeOf(error: unknown, given: unknown): string {
  return attempt(() => {
    let found = given
    // The package may wrap the network's error, and that one the system's.
    for (let at = error, i = 0; found == null && at != null && i < 5; i++) {
      found = (at as { code?: unknown }).code
      at = (at as { cause?: unknown }).cause
    }
    return typeof found === 'string' && /^[A-Za-z][A-Za-z0-9_]{1,40}$/.test(found) ? found : ''
  }, '')
}
