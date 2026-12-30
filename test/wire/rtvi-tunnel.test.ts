/**
 * Ports wire/test_rtvi_tunnel.py. Two of its tests need a running session,
 * `an_app_message_reaches_the_seam` and `speaking_from_an_app_message_puts_nothing_on_the_wire`:
 * they go here when `runSession` works.
 */
import { afterEach, expect, test } from 'vitest'
import { setLogSink } from '../../src/internal/logger.ts'
import { MalformedFrameError, WireSerializer } from '../../src/wire/index.ts'

afterEach(() => setLogSink(null))

test('an unknown envelope body is skipped and not raised', () => {
  // Only field 99: a body this version has never heard of.
  const unknown = Uint8Array.of(0x9a, 0x06, 0x00)
  const lines: string[] = []
  setLogSink(({ level, message }) => lines.push(`${level} ${message}`))
  expect(new WireSerializer().deserializeMessage(unknown)).toBeNull()
  expect(lines).toEqual(['WARNING wire: envelope with no known body (newer peer?); skipping'])
  expect(() => new WireSerializer().deserialize(unknown)).toThrow(MalformedFrameError)
})
