/**
 * Writes down when each message passes every WebSocket of this process, below the SDK, and works out
 * from it how long a cut turn went on talking. Reading the messages waits until it is asked, so that
 * the tape costs the calls little.
 */
import { WebSocket } from 'ws'
import { WireSerializer } from '../../src/wire/index.ts'

interface Passed {
  readonly at: number
  readonly sent: boolean
  readonly data: Uint8Array
}

export interface Silences {
  /** For each interruption of a turn that was speaking: ms until the last frame of that turn, 0 when none came. */
  readonly ms: number[]
  /** Interruptions that came when the turn had nothing left to say. They prove nothing. */
  readonly late: number
}

const tapes = new Map<object, Passed[]>()
const note = (socket: object, sent: boolean, data: Uint8Array): void => {
  const tape = tapes.get(socket) ?? []
  tapes.set(socket, tape)
  tape.push({ at: performance.now(), sent, data })
}

/** Call it before the first connection. */
export function record(): void {
  const { emit, send } = WebSocket.prototype
  // The socket's own `message` event, before any listener has seen it.
  WebSocket.prototype.emit = function (this: WebSocket, event: string | symbol, ...args: unknown[]) {
    if (event === 'message') note(this, false, args[0] as Buffer)
    return Reflect.apply(emit, this, [event, ...args]) as boolean
  }
  WebSocket.prototype.send = function (this: WebSocket, ...args: unknown[]) {
    note(this, true, args[0] as Uint8Array)
    Reflect.apply(send, this, args)
  }
}

/** Reads what was recorded, and forgets it. */
export function silences(): Silences {
  const codec = new WireSerializer()
  const all: Silences & { late: number } = { ms: [], late: 0 }
  for (const tape of tapes.values()) {
    const turnOf = new Map<bigint, bigint>()
    const speaking = new Set<bigint>()
    const cuts: { through: bigint; at: number; last: number }[] = []
    for (const { at, sent, data } of tape) {
      const frame = codec.deserialize(data)
      if (!sent) {
        if (frame.frame !== 'InterruptionFrame') continue
        if ([...speaking].some((id) => turnOf.get(id)! <= frame.throughTurn)) cuts.push({ through: frame.throughTurn, at, last: at })
        else all.late++
        continue
      }
      if (frame.frame === 'SpeechStartFrame') {
        turnOf.set(frame.speechId, frame.turnId)
        speaking.add(frame.speechId)
      }
      const turn = 'speechId' in frame ? turnOf.get(frame.speechId) : 'turnId' in frame ? frame.turnId : null
      if (frame.frame === 'SpeechEndFrame') speaking.delete(frame.speechId)
      for (const cut of cuts) if (turn != null && turn <= cut.through) cut.last = at
    }
    all.ms.push(...cuts.map((cut) => cut.last - cut.at))
  }
  tapes.clear()
  return all
}
