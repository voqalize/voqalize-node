import { readFileSync } from 'node:fs'
import { fromBinary, toJson } from '@bufbuild/protobuf'
import { describe, expect, test } from 'vitest'
import { EnvelopeSchema } from '../../src/wire/gen/voqalize/frames/frames_pb.ts'
import { throwawayCodec } from './fake/throwaway-codec.ts'
import { fromHex, JsonObject, parseJson, stringifyJson, toHex, type Json } from './lossless.ts'
import type { Frame, WireCodec } from './scripted/sdk.ts'
import { generatedPath } from './bench.ts'
import { readGolden, runWireCase, toFrame, wireResults, type WireCase } from './wire.ts'

const text = readFileSync(generatedPath('golden', 'frames.json'), 'utf8')
const golden = ((parseJson(text) as JsonObject).get('cases') as JsonObject[])
const cases = readGolden(text)

/** Equal as JSON values, whatever the order of keys; numbers by their digits. */
const canonical = (json: Json | undefined): string => (json === undefined ? 'absent' : stringifyJson(json, { sortKeys: true }))

/** What an envelope says, with the JSON text inside it read: Python writes that text with spaces. */
function said(hex: string): { envelope: string; payload: string } {
  const envelope = toJson(EnvelopeSchema, fromBinary(EnvelopeSchema, fromHex(hex))) as Record<string, Record<string, string>>
  let payload = ''
  for (const [body, field] of [['sessionStart', 'init'], ['rtvi', 'data']] as const) {
    const json = envelope[body]?.[field]
    if (json === undefined) continue
    payload = stringifyJson(parseJson(json))
    delete envelope[body]![field]
  }
  return { envelope: JSON.stringify(envelope), payload }
}

const problems: string[] = []
let compared = 0
const noHex: string[] = []
const otherPayload: string[] = []
const otherDecoded: string[] = []
/** Equal once both sides are read as JavaScript numbers. */
const sameButRounded = (a: string, b: string): boolean => stringifyJson(JSON.parse(a)) === stringifyJson(JSON.parse(b))
for (const [i, c] of cases.entries()) {
  const want = golden[i]!
  const { entry, trouble } = runWireCase(throwawayCodec, c)
  if (trouble !== null) problems.push(`${c.name}: ${trouble}`)
  const hex = entry.get('hex')
  if (typeof hex !== 'string') {
    if (!c.decodeOnly) noHex.push(c.name)
  } else if (hex !== c.hex) {
    const [got, expected] = [said(hex), said(c.hex)]
    if (got.envelope !== expected.envelope) problems.push(`${c.name}: hex`)
    if (got.payload !== expected.payload) otherPayload.push(c.name)
  }
  // `decoded` in a case that is also encoded, `expect` or `expect_error` in a decode-only one.
  const strict = want.has('decoded') ? 'decoded' : 'expect'
  for (const [key, got, failed] of [
    [strict, 'decoded', 'error'],
    ['expect_lenient', 'decoded_lenient', 'error_lenient'],
  ] as const) {
    if (want.has(key)) {
      compared++
      const [is, should] = [canonical(entry.get(got)), canonical(want.get(key))]
      if (is !== should) (sameButRounded(is, should) ? otherDecoded : problems).push(`${c.name}: ${got}: ${is} for ${should}`)
    } else if (want.has(`${key}_error`)) {
      compared++
      if (!entry.has(failed)) problems.push(`${c.name}: ${got} should have failed`)
    }
  }
}

describe('every golden case, with the throwaway codec', () => {
  test('gives what Python gives', () => {
    expect(cases.length).toBeGreaterThan(100)
    expect(problems).toEqual([])
    expect(compared).toBe(cases.length + cases.filter((c) => c.lenient).length)
  })
  test('inside init and data only two things change: numbers beyond 2^53, and where number-like keys stand', () => {
    expect(otherPayload.filter((name) => !name.endsWith('_number_like_keys'))).toEqual(['session_start_init_numbers'])
    expect(otherDecoded.map((text) => text.split(':')[0])).toEqual(['session_start_init_numbers'])
  })
  test('only a spoken language given as an enum member has no bytes', () => {
    const member = (c: JsonObject): boolean => {
      const at = ['config', 'tts', 'language', 'enum'].reduce<Json | undefined>(
        (json, key) => (json instanceof JsonObject ? json.get(key) : undefined),
        c.get('fields'),
      )
      return at === 'Language'
    }
    const members = golden.filter(member)
    expect(noHex.sort()).toEqual(members.map((c) => c.get('name')).sort())
    expect(noHex).toHaveLength(27)
  })
})

describe('the runner keeps what the codec did', () => {
  const one = (c: Partial<WireCase>): WireCase => ({
    name: 'x', frame: 'EndFrame', fields: new JsonObject(), hex: '', decodeOnly: false, lenient: false, ...c,
  })
  const codec = (over: Partial<WireCodec>): WireCodec => ({ ...throwawayCodec, ...over })
  const refuse = (): never => {
    throw new Error('no')
  }

  test('an encode that throws leaves no hex and says why', () => {
    const { entry, trouble } = runWireCase(codec({ encode: refuse }), one({}))
    expect([entry.has('hex'), trouble]).toEqual([false, 'encode failed: Error: no'])
  })
  test('a decode that throws is a result, and null from the lenient one is too', () => {
    const { entry } = runWireCase(codec({ decode: refuse, decodeLenient: () => null }), one({ lenient: true }))
    expect(stringifyJson(entry)).toBe('{"name":"x","hex":"' + toHex(throwawayCodec.encode({ frame: 'EndFrame' })) + '","error":"Error: no","decoded_lenient":null}')
  })
  test('64-bit ids keep every digit both ways, and a forgotten field is not made up', () => {
    const big = 2n ** 64n - 1n
    const fields = parseJson(`{"speech_id": ${big}}`) as JsonObject
    expect(toFrame('SpeechEndFrame', fields)).toEqual({ frame: 'SpeechEndFrame', speechId: big })
    const rounded = codec({ decode: () => ({ frame: 'SpeechStartFrame', speechId: big }) as Frame })
    const { entry } = runWireCase(rounded, one({ decodeOnly: true }))
    expect(stringifyJson(entry.get('decoded')!)).toBe(`{"speech_id":${big}}`)
  })
  test('a frame or a field the runner does not know is refused', () => {
    expect(() => toFrame('NoFrame', new JsonObject())).toThrow('no frame is called NoFrame')
    expect(() => toFrame('EndFrame', new JsonObject([['x', 1 as never]]))).toThrow('EndFrame has no field x')
  })
  test('the file is sorted by name', () => {
    const file = wireResults('@voqalize/agent-sdk test', throwawayCodec, [one({ name: 'b' }), one({ name: 'a' })], () => {})
    expect(file).toMatch(/^\{\n {2}"source": "@voqalize\/agent-sdk test",\n {2}"cases": \[\n[^]*"a"[^]*"b"[^]*\}\n$/)
  })
})
