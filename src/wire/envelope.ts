import { isUtf8 } from 'node:buffer'
import { fromBinary, ScalarType, type DescField, type DescMessage } from '@bufbuild/protobuf'
import { BinaryReader, WireType } from '@bufbuild/protobuf/wire'
import { EnvelopeSchema, type Envelope } from './gen/voqalize/frames/frames_pb.ts'

/**
 * Reads the bytes of one message as Python's protobuf does. The library is looser: it takes a field
 * by its number and never looks at the wire type, so a field of another type reads as nonsense, and a
 * message inside may run past its own end. Here a field of the wrong type is an unknown field, which
 * is left out, and a message that is cut short throws.
 */
export function readEnvelope(data: Uint8Array): Envelope {
  return fromBinary(EnvelopeSchema, onlyTyped(EnvelopeSchema, data))
}

/** What to do with the content of a field. Null leaves the field out. */
type Clean = ((value: Uint8Array) => Uint8Array | null) | null

const asItIs = (value: Uint8Array): Uint8Array => value

/** The same bytes without what the message has no field of that type for. */
function onlyTyped(message: DescMessage, data: Uint8Array): Uint8Array {
  return keepTyped(data, (number, wireType) => {
    const field = message.fields.find((each) => each.number === number)
    if (field === undefined || !fits(field, wireType)) return null
    if (field.fieldKind === 'message') return (value) => onlyTyped(field.message, value)
    if (field.fieldKind === 'map') return onlyEntry
    return field.fieldKind === 'list' && field.scalar !== ScalarType.STRING ? wholeNumbers : asItIs
  })
}

/** Many numbers in one field: the last one must end where the field does. */
function wholeNumbers(value: Uint8Array): Uint8Array {
  if ((value.at(-1) ?? 0) & 0x80) throw new RangeError('premature EOF')
  return value
}

/**
 * An entry of a map is a message of a key and a value; the wire has one map, of strings to whole
 * numbers. Python leaves out the whole entry when it holds anything else, but refuses a key
 * that is not text all the same.
 */
function onlyEntry(data: Uint8Array): Uint8Array | null {
  const typed = keepTyped(data, (number, wireType) => {
    if (number === 1 && wireType === WireType.LengthDelimited) return utf8
    return number === 2 && wireType === WireType.Varint ? asItIs : null
  })
  return typed === data ? data : null
}

function utf8(value: Uint8Array): Uint8Array {
  if (!isUtf8(value)) throw new TypeError('not UTF-8')
  return value
}

function keepTyped(data: Uint8Array, cleaner: (number: number, wireType: WireType) => Clean): Uint8Array {
  const input = new BinaryReader(data)
  const kept: Uint8Array[] = []
  let changed = false
  while (input.pos < input.len) {
    const start = input.pos
    const [number, wireType] = input.tag()
    const afterTag = input.pos
    const clean = cleaner(number, wireType)
    if (clean === null || wireType !== WireType.LengthDelimited) {
      input.skip(wireType, number)
      if (input.pos > input.len) throw new RangeError('premature EOF')
      if (wireType === WireType.Varint && input.pos - afterTag > 10) throw new RangeError('a number is too long')
      if (clean === null) changed = true
      else kept.push(data.subarray(start, input.pos))
      continue
    }
    const value = input.bytes()
    const cleaned = clean(value)
    if (cleaned === value) {
      kept.push(data.subarray(start, input.pos))
    } else {
      changed = true
      if (cleaned !== null) kept.push(data.subarray(start, afterTag), lengthOf(cleaned), cleaned)
    }
  }
  return changed ? Buffer.concat(kept) : data
}

/** Whether Python's reader takes this wire type for the field. The wire has whole numbers, text and messages only. */
function fits(field: DescField, wireType: WireType): boolean {
  if (field.fieldKind === 'list' && field.scalar !== ScalarType.STRING) {
    return wireType === WireType.LengthDelimited || wireType === WireType.Varint
  }
  const isNumber = field.fieldKind === 'enum' || (field.fieldKind === 'scalar' && field.scalar !== ScalarType.STRING)
  return wireType === (isNumber ? WireType.Varint : WireType.LengthDelimited)
}

function lengthOf(value: Uint8Array): Uint8Array {
  const bytes: number[] = []
  let left = value.byteLength
  for (; left > 0x7f; left >>>= 7) bytes.push((left & 0x7f) | 0x80)
  return Uint8Array.from([...bytes, left])
}
