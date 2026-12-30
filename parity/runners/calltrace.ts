/**
 * Reads the relay's trace (`python/relay.py`) and takes out what may vary between two runs that
 * behave the same. Every rule and its reason is in CONTRACT.md, "Layer 7", "Normalization".
 */
import { JsonNumber, JsonObject, parseJson, stringifyJson, type Json } from './lossless.ts'

/** One connection's events as one line each, in order, for each direction. */
export interface Normalized {
  /** From the driver to the brain: the dial, frames, the driver's close. */
  readonly driver: string[]
  /** From the brain to the driver: frames, its close, or a refused dial. */
  readonly brain: string[]
}

/** Numbers the signing keys that one kit run names, in order of first appearance. */
export class Keys {
  readonly #seen: string[] = []
  name(kid: string): string {
    if (!this.#seen.includes(kid)) this.#seen.push(kid)
    return `<key ${this.#seen.indexOf(kid) + 1}>`
  }
}

type Fields = Record<string, Json | undefined>

const fieldsOf = (json: Json | undefined): Fields =>
  json instanceof JsonObject ? (Object.fromEntries(json.entries) as Fields) : {}
const integer = (json: Json | undefined): bigint | null =>
  json instanceof JsonNumber && /^-?[0-9]+$/.test(json.source) ? BigInt(json.source) : null
const line = (kind: string, fields?: object): string =>
  fields === undefined ? kind : `${kind} ${stringifyJson(fields, { sortKeys: true })}`

/** The events of each connection of a trace, in the order they were recorded. */
export function readTrace(text: string): Map<number, Fields[]> {
  const calls = new Map<number, Fields[]>()
  for (const row of text.split('\n')) {
    if (row === '') continue
    const event = fieldsOf(parseJson(row))
    const conn = Number(integer(event['conn']))
    const events = calls.get(conn) ?? []
    calls.set(conn, [...events, event])
  }
  return calls
}

/** JSON text with its values and the order of its keys, but one spelling of spaces and escapes. */
function respell(json: Json | undefined): Json {
  if (typeof json !== 'string' || json === '') return json ?? null
  try {
    return stringifyJson(parseJson(json))
  } catch {
    return json
  }
}

function auth(json: Json | undefined, session: Json | undefined, keys: Keys): object {
  const { header, claims, ...rest } = fieldsOf(json)
  const out: Record<string, unknown> = rest
  if (header !== undefined) {
    const jose = fieldsOf(header)
    if (typeof jose['kid'] === 'string') jose['kid'] = keys.name(jose['kid'])
    out['header'] = jose
  }
  if (claims !== undefined) {
    const { iat, exp, ...others } = fieldsOf(claims)
    if (session !== undefined && others['sub'] === session) others['sub'] = '<session>'
    const [from, to] = [integer(iat), integer(exp)]
    out['claims'] = from === null || to === null ? fieldsOf(claims) : { ...others, 'exp-iat': to - from }
  }
  return out
}

/** One connection, normalized. All connections of one kit run share `keys`. */
export function normalize(events: readonly Fields[], keys: Keys): Normalized {
  const out: Normalized = { driver: [], brain: [] }
  const session = fieldsOf(events.find((e) => e['kind'] === 'open')?.['query'])['session_id']
  const first = events.find((e) => e['dir'] === 'b2d' && e['frame'] === 'SpeechStart')
  const base = integer(fieldsOf(first?.['fields'])['speech_id'])

  const frame = (event: Fields): string => {
    const name = event['frame'] as string
    const fields: Record<string, unknown> = fieldsOf(event['fields'])
    if (session !== undefined && fields['session_id'] === session) fields['session_id'] = '<session>'
    if ('init' in fields) fields['init'] = respell(fields['init'] as Json)
    if (name === 'RTVI') fields['data'] = respell(fields['data'] as Json)
    const speech = integer(fields['speech_id'] as Json | undefined)
    if (speech !== null && base !== null) fields['speech_id'] = speech - base + 1n
    if (name === 'TurnStep') {
      delete fields['start_ms']
      delete fields['duration_ms']
      if ('first_output_ms' in fields) fields['first_output_ms'] = '<present>'
    }
    if (event['fields'] !== undefined) return line(name, fields)
    const { error, hex = null } = event // not decoded
    return line(name, error === undefined ? { hex } : { error, hex })
  }
  for (const event of events) {
    const kind = event['kind'] as string
    let text: string
    if (kind === 'open') {
      const query: Record<string, unknown> = fieldsOf(event['query'])
      if (session !== undefined) query['session_id'] = '<session>'
      text = line(kind, { path: event['path'], query, auth: auth(event['auth'], session, keys) })
    } else if (kind === 'rejected') text = line(kind, { status: event['status'] })
    else if (kind === 'close') text = line(kind, { code: event['code'], reason: event['reason'] })
    else if (kind === 'text') text = line(kind, { text: event['text'] })
    else if (kind === 'drop') text = kind
    else text = frame(event)
    out[event['dir'] === 'b2d' ? 'brain' : 'driver'].push(text)
  }
  return out
}

/** Where two lists of events first differ, or null. */
export function firstDifference(aName: string, a: readonly string[], bName: string, b: readonly string[]): string | null {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === b[i]) continue
    const at = `event ${i + 1} of ${a.length}/${b.length} differs`
    return `${at}:\n  ${aName}: ${a[i] ?? '(nothing)'}\n  ${bName}: ${b[i] ?? '(nothing)'}`
  }
  return null
}
