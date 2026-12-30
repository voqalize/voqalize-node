/** Ports wire/test_opaque_json_roundtrip.py: `init` and `data` belong to others, and come through as they are. */
import { expect, test } from 'vitest'
import { RTVIFrame, RTVIType, SessionStartFrame, WireSerializer } from '../../src/wire/index.ts'

const serializer = new WireSerializer()

test('nested init', () => {
  const init = { k1: 'v1', n: 42, flag: true, nested: { deeper: { list: [1, 'two', { three: 3.5 }] } } }
  const out = serializer.deserialize(serializer.serialize(new SessionStartFrame({ turnId: 1n, sessionId: 's', init })))
  expect(out).toMatchObject({ frame: 'SessionStartFrame', init })
})

test('RTVI data', () => {
  const data = { t: 'form_submitted', d: { rows: [{ id: 1 }], meta: { ms: 12.5 } } }
  const out = serializer.deserialize(serializer.serialize(new RTVIFrame({ type: RTVIType.CLIENT_MESSAGE, data, id: 'req-7' })))
  expect(out).toMatchObject({ frame: 'RTVIFrame', data, id: 'req-7' })
})

test('RTVI data need not be an object', () => {
  for (const data of [[1, 2, 3], 'plain', 7, true]) {
    const out = serializer.deserialize(serializer.serialize(new RTVIFrame({ type: RTVIType.UI_EVENT, data })))
    expect(out).toMatchObject({ frame: 'RTVIFrame', data })
  }
})
