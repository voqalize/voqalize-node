/**
 * Layer 2: the wire. Runs every golden case (`golden/frames.json`) through the SDK's codec and
 * writes what it did to `parity/results/wire.json`, in the format of CONTRACT.md, "Go golden
 * results". The judge compares, this file never does.
 *
 *     node parity/runners/wire.ts [--case NAME]... [--out FILE] [--show]
 *
 * WHAT THE CODEC IS GIVEN. Ids and counts are bigint, at full size. Everything inside `init` and
 * `data` is an ordinary JavaScript value, as a brain would pass it: numbers beyond 2^53 are rounded
 * on the way in (approved difference 4) and number-like keys come first. The bytes to decode are
 * Python's, untouched. The results keep every digit the codec gave.
 *
 * WHAT NODE DOES NOT HAVE. There is no `Language` enum, so a case whose `tts.language` is a member
 * of it has no `hex` here: `differs.yaml` leaves those out. A `Voice` member is its id. Python's
 * deprecated `SttConfig.language` is always the first of `languages`; Node's config has only
 * `languages`, so this runner fills one from the other, both ways.
 *
 * A codec that throws on `encode` leaves no `hex`, which the judge reports, and the reason goes to
 * stderr with exit code 1.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import {
  compareCodePoints,
  fromHex,
  JsonNumber,
  JsonObject,
  parseJson,
  stringifyJson,
  toBigInt,
  toHex,
  toPlain,
  type Json,
} from './lossless.ts'
import { camel, camelKeys } from './scripted/brain.ts'
import { loadSdk, type Capability, type Config, type Frame, type WireCodec } from './scripted/sdk.ts'
import { RESULTS_DIR, sharedPath } from './shared.ts'

// ─── The frames ───────────────────────────────────────────────────────────────

/**
 * How a field goes in and out. `id` is 64 bits, `json` a customer's payload. The second entry is
 * the value when a case leaves the field out: Python's constructor default.
 */
type Kind = 'id' | 'plain' | 'json' | 'capabilities' | 'counts' | 'config'
type FieldSpec = readonly [kind: Kind, otherwise: unknown]

const ID: FieldSpec = ['id', 0n]
const MAYBE_ID: FieldSpec = ['id', null]
const TEXT: FieldSpec = ['plain', '']
const INT: FieldSpec = ['plain', 0]
const NO: FieldSpec = ['plain', false]
const NONE: FieldSpec = ['plain', null]

/** Every frame, with Python's field names. */
const FRAMES: { [T in Frame['type']]: Readonly<Record<string, FieldSpec>> } = {
  SessionStartFrame: {
    session_id: TEXT,
    turn_id: ID,
    init: ['json', {}],
    wire_version: ['plain', 3],
    capabilities: ['capabilities', new Set()],
  },
  UserMessageFrame: { turn_id: ID, text: TEXT, language: TEXT },
  UserIdleFrame: { turn_id: ID, level: ['plain', 1], idle_ms: INT },
  InterruptionFrame: { through_turn: ID },
  FinalizeFrame: { speech_id: ID, heard_text: TEXT },
  ResponseFrame: { request_id: ID, accepted: ['plain', true], detail: TEXT, code: NONE },
  SpeechStartFrame: { speech_id: ID, turn_id: ID },
  SpeechChunkFrame: { speech_id: ID, text: TEXT },
  SpeechEndFrame: { speech_id: ID },
  SpeechCancelFrame: { speech_id: ID },
  TurnStepFrame: {
    turn_id: ID,
    kind: TEXT,
    name: TEXT,
    provider: TEXT,
    start_ms: INT,
    duration_ms: INT,
    first_output_ms: NONE,
    counts: ['counts', {}],
  },
  ConfigureFrame: { request_id: ID, config: ['config', {}] },
  RTVIFrame: { type: ['plain', 'server-message'], data: ['json', null], id: NONE, turn_id: MAYBE_ID },
  EndFrame: {},
  CancelFrame: { reason: NONE },
  ErrorFrame: { code: ['plain', 'internal'], message: TEXT, fatal: NO },
}

const CONFIG = {
  tts: ['voice', 'language'],
  stt: ['language', 'model', 'languages', 'patience'],
  idle: ['timeout_ms'],
  ack: ['enabled'],
  redial: ['enabled'],
  late: ['enabled', 'after_ms', 'text'],
} as const

/** The SDK's name of a field. `type` is the frame's own tag, so the RTVI type has another name. */
const sdkName = (frame: string, field: string): string =>
  frame === 'RTVIFrame' && field === 'type' ? 'rtviType' : camel(field)

const isFrameType = (name: string): name is Frame['type'] => Object.hasOwn(FRAMES, name)

// ─── In: a case's constructor arguments to a frame object ─────────────────────

/** `{"enum": …, "value": …}` is a member of one of Python's catalogs. */
const isMember = (json: Json | undefined): json is JsonObject => json instanceof JsonObject && json.has('enum')
const unwrap = (json: Json): Json => (isMember(json) ? json.get('value')! : json)

/** Whether the case names the spoken language with the enum, which Node cannot write. */
function needsLanguageEnum(fields: JsonObject): boolean {
  const config = fields.get('config')
  const tts = config instanceof JsonObject ? config.get('tts') : undefined
  return tts instanceof JsonObject && isMember(tts.get('language'))
}

function toConfig(json: Json): Config {
  const config: Record<string, unknown> = {}
  for (const [name, section] of (json as JsonObject).entries) {
    if (section === null) continue
    const entries = (section as JsonObject).entries.map(([key, value]): [string, Json] => [
      key,
      Array.isArray(value) ? value.map(unwrap) : unwrap(value),
    ])
    const { language, ...rest } = camelKeys(new JsonObject(entries))
    if (name === 'stt') config[name] = { ...rest, languages: rest['languages'] ?? (language === undefined ? [] : [language]) }
    else config[name] = language === undefined ? rest : { ...rest, language }
  }
  return config
}

export function toFrame(type: string, fields: JsonObject): Frame {
  if (!isFrameType(type)) throw new Error(`no frame is called ${type}`)
  const specs = FRAMES[type]
  const unknown = fields.entries.map(([key]) => key).filter((key) => !Object.hasOwn(specs, key))
  if (unknown.length > 0) throw new Error(`${type} has no field ${unknown.join(', ')}`)

  const frame: Record<string, unknown> = { type }
  for (const [field, [kind, otherwise]] of Object.entries(specs)) {
    const json = fields.get(field)
    frame[sdkName(type, field)] = json === undefined ? otherwise : json === null ? null : read(kind, json)
  }
  if (type === 'SessionStartFrame') frame['initJson'] = '' // encode writes `init`
  return frame as Frame
}

function read(kind: Kind, json: Json): unknown {
  switch (kind) {
    case 'id':
      return toBigInt(json)
    case 'capabilities':
      return new Set(toPlain(json) as Capability[])
    case 'counts':
      return Object.fromEntries((json as JsonObject).entries.map(([key, count]) => [key, toBigInt(count)]))
    case 'config':
      return toConfig(json)
    case 'plain':
    case 'json':
      return toPlain(json)
  }
}

// ─── Out: a frame object to the `expect` convention ───────────────────────────

/** A field the codec left undefined is left out, so the judge names it. */
export function fromFrame(frame: Frame): JsonObject {
  const values = frame as unknown as Record<string, unknown>
  const entries: [string, Json][] = []
  for (const [field, [kind]] of Object.entries(FRAMES[frame.type])) {
    const value = values[sdkName(frame.type, field)]
    if (value === undefined) continue
    entries.push([field, value === null ? null : write(kind, value)])
  }
  return new JsonObject(entries)
}

function write(kind: Kind, value: unknown): Json {
  switch (kind) {
    case 'capabilities':
      return [...(value as Set<string>)].sort(compareCodePoints)
    case 'counts':
      return new JsonObject(
        Object.entries(value as object)
          .sort(([a], [b]) => compareCodePoints(a, b))
          .map(([key, count]) => [key, writeJson(count)]),
      )
    case 'config':
      return fromConfig(value as Record<string, Record<string, unknown> | null>)
    default:
      return writeJson(value)
  }
}

/** A value as it is, except that JSON has no non-finite numbers. */
function writeJson(value: unknown): Json {
  if (typeof value === 'number' && !Number.isFinite(value)) return new JsonObject([['nonfinite', String(value)]])
  if (Array.isArray(value)) return value.map(writeJson)
  if (typeof value === 'object' && value !== null) {
    return new JsonObject(Object.entries(value).map(([key, item]) => [key, writeJson(item)]))
  }
  return parseJson(stringifyJson(value))
}

function fromConfig(config: Record<string, Record<string, unknown> | null>): JsonObject {
  return new JsonObject(
    Object.entries(CONFIG).map(([name, fields]) => {
      const section = config[name]
      if (section == null) return [name, null]
      const values: Record<string, unknown> = { ...section }
      if (name === 'stt') values['language'] = (section['languages'] as string[] | null)?.[0] ?? null
      const known = fields.filter((field) => values[camel(field)] !== undefined)
      return [name, new JsonObject(known.map((field) => [field, writeJson(values[camel(field)])]))]
    }),
  )
}

// ─── One case ─────────────────────────────────────────────────────────────────

export interface WireCase {
  name: string
  frame: string
  fields: JsonObject
  hex: string
  decodeOnly: boolean
  /** Whether lenient decoding is asked for as well. */
  lenient: boolean
}

export function readGolden(text: string): WireCase[] {
  const cases = (parseJson(text) as JsonObject).get('cases')
  if (!Array.isArray(cases) || cases.length === 0) throw new Error('the golden file has no cases')
  return cases.map((c) => {
    if (!(c instanceof JsonObject)) throw new Error('a golden case is a JSON object')
    const name = String(c.get('name'))
    const fields = c.get('fields')
    const hex = c.get('hex')
    if (!(fields instanceof JsonObject) || typeof hex !== 'string') throw new Error(`${name}: needs fields and hex`)
    return {
      name,
      frame: String(c.get('frame')),
      fields,
      hex,
      decodeOnly: c.get('decode_only') === true,
      lenient: c.has('expect_lenient') || c.has('expect_lenient_error'),
    }
  })
}

/** The case's entry in the results, and what went wrong beside it. */
export function runWireCase(codec: WireCodec, c: WireCase): { entry: JsonObject; trouble: string | null } {
  const entry = new JsonObject([['name', c.name]])
  let trouble: string | null = null
  if (!c.decodeOnly && !needsLanguageEnum(c.fields)) {
    try {
      entry.entries.push(['hex', toHex(codec.encode(toFrame(c.frame, c.fields)))])
    } catch (error) {
      trouble = `encode failed: ${errorText(error)}`
    }
  }
  const decode = (read: () => Frame | null, decoded: string, failed: string): void => {
    let frame: Frame | null
    try {
      frame = read()
    } catch (error) {
      entry.entries.push([failed, errorText(error)])
      return
    }
    entry.entries.push([decoded, frame === null ? null : fromFrame(frame)])
  }
  const data = fromHex(c.hex)
  decode(() => codec.decode(data), 'decoded', 'error')
  if (c.lenient) decode(() => codec.decodeLenient(data), 'decoded_lenient', 'error_lenient')
  return { entry, trouble }
}

/** Never blank: the results format wants a text. */
function errorText(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : `threw ${String(error)}`
}

export function wireResults(source: string, codec: WireCodec, cases: WireCase[], onTrouble: (text: string) => void): string {
  const entries = cases
    .toSorted((a, b) => compareCodePoints(a.name, b.name))
    .map((c) => {
      const { entry, trouble } = runWireCase(codec, c)
      if (trouble !== null) onTrouble(`${c.name}: ${trouble}`)
      return entry
    })
  return stringifyJson({ source, cases: entries }, { indent: 2 }) + '\n'
}

// ─── The command ──────────────────────────────────────────────────────────────

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { case: { type: 'string', multiple: true }, out: { type: 'string' }, show: { type: 'boolean' } },
  })
  const only = values.case
  if (only !== undefined && values.out === undefined && values.show !== true) {
    throw new Error('--case needs --show or --out: parity/results/wire.json always holds every case')
  }
  const cases = readGolden(readFileSync(sharedPath('golden', 'frames.json'), 'utf8')).filter(
    (c) => only === undefined || only.includes(c.name),
  )
  if (cases.length === 0) throw new Error('no such case')
  const { codec, source } = await loadSdk()

  let troubles = 0
  const text = wireResults(source, codec, cases, (trouble) => {
    troubles++
    process.stderr.write(`${trouble}\n`)
  })
  if (values.show === true) process.stdout.write(text)
  const out = values.out ?? (only === undefined ? join(RESULTS_DIR, 'wire.json') : undefined)
  if (out !== undefined) {
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, text)
  }
  process.stderr.write(`wire: ran ${cases.length} cases, ${troubles} with trouble\n`)
  return troubles === 0 ? 0 : 1
}

if (import.meta.main) process.exit(await main())
