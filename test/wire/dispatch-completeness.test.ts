/** Ports wire/test_dispatch_completeness.py: nothing in the proto is without a frame, and no frame without its bytes. */
import { create, toBinary } from '@bufbuild/protobuf'
import { expect, test } from 'vitest'
import * as pb from '../../src/wire/gen/voqalize/frames/frames_pb.ts'
import { isDroppable, isPriority } from '../../src/wire/frames.ts'
import * as wire from '../../src/wire/index.ts'

const serializer = new wire.WireSerializer()
const classes = Object.entries(wire).filter(([name]) => name.endsWith('Frame')) as [string, new () => wire.Frame][]

test('every frame class has an encoder and a decoder', () => {
  expect(classes).toHaveLength(16)
  for (const [name, Class] of classes) {
    const frame = new Class()
    expect(frame.frame).toBe(name)
    expect(serializer.deserialize(serializer.serialize(frame))).toBeInstanceOf(Class)
  }
})

test('every body of the envelope has a decoder', () => {
  const bodies = pb.EnvelopeSchema.oneofs[0]!.fields
  expect(bodies).toHaveLength(classes.length)
  const frames = bodies.map((field) => {
    // Two bodies are refused when empty: a request needs its op, and an RTVI frame its type.
    const value = { request: { op: { case: 'configure', value: {} } }, rtvi: { type: 1 } }[field.localName] ?? {}
    const body = { case: field.localName, value } as never
    return serializer.deserialize(toBinary(pb.EnvelopeSchema, create(pb.EnvelopeSchema, { body }))).frame
  })
  expect(frames.sort()).toEqual(classes.map(([name]) => name).sort())
})

test('every capability, error code and RTVI type of the proto has a name', () => {
  const numbers = (schema: typeof pb.CapabilitySchema | typeof pb.ErrorCodeSchema | typeof pb.RTVITypeSchema): number[] =>
    schema.values.map((value) => value.number).filter((number) => number !== 0)
  const read = (body: unknown): wire.Frame =>
    serializer.deserialize(toBinary(pb.EnvelopeSchema, create(pb.EnvelopeSchema, { body: body as never })))

  const capabilities = numbers(pb.CapabilitySchema)
  expect(read({ case: 'sessionStart', value: { capabilities } })).toMatchObject({ capabilities: new Set(Object.values(wire.Capability)) })
  expect(capabilities).toHaveLength(Object.keys(wire.Capability).length)

  const codes = numbers(pb.ErrorCodeSchema).map((code) => (read({ case: 'error', value: { code } }) as wire.ErrorFrame).code)
  expect(new Set([...codes, 'unknown'])).toEqual(new Set(Object.values(wire.ErrorCode)))
  expect(codes).not.toContain('unknown')

  const types = numbers(pb.RTVITypeSchema).map((type) => (read({ case: 'rtvi', value: { type } }) as wire.RTVIFrame).type)
  expect(new Set(types)).toEqual(new Set(Object.values(wire.RTVIType)))
})

test('of all frames, only new speech and app messages may be dropped, and only three overtake', () => {
  const which = (rule: (frame: wire.Frame) => boolean) => classes.filter(([, Class]) => rule(new Class())).map(([name]) => name).sort()
  expect(which(isDroppable)).toEqual(['RTVIFrame', 'SpeechChunkFrame'])
  expect(which(isPriority)).toEqual(['CancelFrame', 'InterruptionFrame', 'SessionStartFrame'])
})
