/** Ports wire/test_malformed_bytes.py. Below it: bytes that the protobuf library reads and Python does not. */
import { describe, expect, test } from 'vitest'
import { MalformedFrameError, WireSerializer, type TurnStepFrame } from '../../src/wire/index.ts'

const serializer = new WireSerializer()
const hex = (text: string): Uint8Array => Buffer.from(text.replaceAll(' ', ''), 'hex')

test('text input is rejected', () => {
  expect(() => serializer.deserialize('not bytes' as never)).toThrow(MalformedFrameError)
  expect(() => serializer.deserializeMessage('not bytes' as never)).toThrow('WireSerializer is binary; got string input.')
  expect(() => serializer.deserialize(null as never)).toThrow(MalformedFrameError)
})

test('garbage bytes are rejected', () => {
  expect(() => serializer.deserialize(hex('ff ff ff ff ff ff ff ff'))).toThrow(MalformedFrameError)
  expect(() => serializer.deserializeMessage(hex('ff ff ff ff ff ff ff ff'))).toThrow(MalformedFrameError)
})

test('an empty envelope is rejected', () => {
  expect(() => serializer.deserialize(new Uint8Array())).toThrow(MalformedFrameError)
  expect(() => serializer.deserialize(new Uint8Array())).toThrow(/no body/)
})

// What Python answers was found by running it on 200,000 broken messages; these are the kinds that differed.
describe('the wire type of a field is looked at', () => {
  test.each([
    ['a body of the wrong type is no body', '60 00', null],
    ['and is not read as one that is cut short', '08 0d', null],
    ['nor does it hide the one after it', '50 04 08 0c 12 00', 'UserMessageFrame'],
    ['a number where the text belongs', '12 06 08 02 10 05 18 01', 'UserMessageFrame'],
  ])('%s', (_name, bytes, frame) => {
    expect(serializer.deserializeMessage(hex(bytes))?.frame ?? null).toBe(frame)
  })
  test('the text is then as if it were not sent', () => {
    expect(serializer.deserialize(hex('12 06 08 02 10 05 18 01'))).toEqual({ frame: 'UserMessageFrame', turnId: 2n, text: '', language: '' })
  })
  test('an entry of counts with anything else in it is left out whole', () => {
    const step = (entry: string, length: string): unknown =>
      (serializer.deserialize(hex(`82 01 ${length} ${entry}`)) as TurnStepFrame).counts
    expect(step('42 05 0a 01 61 10 07', '07')).toEqual({ a: 7n })
    expect(step('42 07 0a 01 61 10 07 40 00', '09')).toEqual({})
    expect(() => step('42 05 0a 01 e1 30 04', '07')).toThrow(MalformedFrameError)
    expect(() => step('42 08 0a 01 e1 0a 01 61 30 04', '0a')).toThrow(MalformedFrameError)
  })
  test.each([
    ['a number of four bytes that is cut short', '15 00'],
    ['a message that runs past the end of the one it is in', '52 05 08 01 12 05 0a 00'],
    ['a list of numbers that ends in the middle of one', '0a 03 2a 01 be 52 11 08 95 03 12 0c 0a 04 22 02 74 61 12 04 1a 02 74 61'],
    ['a number of eleven bytes', '30 ff ff ff ff ff ff ff ff ff ff 01'],
  ])('%s is refused', (_name, bytes) => {
    expect(() => serializer.deserializeMessage(hex(bytes))).toThrow(MalformedFrameError)
  })
})
