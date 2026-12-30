/** Ports wire/test_unknown_frame_raises.py. */
import { expect, test } from 'vitest'
import { UnsupportedFrameError, WireSerializer } from '../../src/wire/index.ts'

test('what is not a frame is refused', () => {
  for (const value of [{ frame: 'NotInDispatchFrame', blah: 'x' }, {}, null, undefined, 'EndFrame', { frame: 'toString' }, { frame: 5 }]) {
    expect(() => new WireSerializer().serialize(value as never)).toThrow(UnsupportedFrameError)
  }
})
