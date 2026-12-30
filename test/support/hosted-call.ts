import { FakeClock } from '../../parity/runners/fake/clock.ts'
import { hostSession } from '../../src/hosting/run-session.ts'
import type { Brain } from '../../src/index.ts'
import { SessionStartFrame, type Frame } from '../../src/wire/frames.ts'
import { WireSerializer } from '../../src/wire/index.ts'
import { rest } from './adapter.ts'

/** One call on the wire, with the bytes that Voqalize sends. Several run side by side in one process. */
export function hostedCall<B extends Brain>(sessionId: string, brain: B, build: () => Brain = () => brain) {
  const wire = new WireSerializer()
  const waiting: Uint8Array[] = []
  let wake = (): void => {}
  const frames: Frame[] = []
  const send = async (frame: Frame) => {
    waiting.push(wire.serialize(frame))
    wake()
    await rest(10)
  }
  const over = hostSession({
    send: (data: Uint8Array) => void frames.push(wire.deserialize(data)),
    async recv(): Promise<Uint8Array> {
      while (waiting.length === 0) await new Promise<void>((resolve) => { wake = resolve })
      return waiting.shift()!
    },
  }, { brain: build, sessionId, identity: { agentId: 'a' }, clock: new FakeClock() })
  const said = () => frames.map((frame) => (frame.frame === 'SpeechChunkFrame' ? frame.text : '')).join('')
  return { brain, frames, send, said, over, start: () => send(new SessionStartFrame({ sessionId, turnId: 1n })) }
}
