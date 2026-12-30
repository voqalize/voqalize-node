/** Whether all that one call of the load check received is its own: see `LoadBrain` in `server.ts`. */
import type { Frame } from '../../src/wire/index.ts'

/** How many chunks a turn has that nobody cuts. */
export const CHUNKS = 8

export interface Said {
  readonly text: string
  /** The caller talked over the answer, so it may be short. */
  readonly cut: boolean
}

/** What is wrong with the frames of the call `name`, whose caller said `turns`. */
export function problemsOf(name: string, turns: ReadonlyMap<bigint, Said>, frames: readonly Frame[]): string[] {
  const problems: string[] = []
  const say = (text: string): void => void problems.push(`${name}: ${text}`)
  const turnOf = new Map<bigint, bigint>()
  const heard = new Map<bigint, string>()
  const wanted = (turn: bigint | undefined): string | undefined =>
    turn === 1n ? `${name} greeting ` : turn !== undefined && turns.has(turn) ? `${name} ${turns.get(turn)!.text} ` : undefined

  for (const frame of frames) {
    if (frame.frame === 'SpeechStartFrame') {
      turnOf.set(frame.speechId, frame.turnId)
      if (wanted(frame.turnId) === undefined) say(`speech for turn ${frame.turnId}, which it never had`)
    } else if (frame.frame === 'SpeechChunkFrame') {
      const turn = turnOf.get(frame.speechId)
      if (frame.text !== wanted(turn)) say(`heard ${JSON.stringify(frame.text)} in turn ${turn}`)
      if (turn !== undefined) heard.set(turn, (heard.get(turn) ?? '') + frame.text)
    } else if (frame.frame === 'RTVIFrame') {
      const { caller, said } = frame.data as { caller: string; said: string }
      if (caller !== name || frame.turnId === null || turns.get(frame.turnId)?.text !== said) {
        say(`a message of ${caller}, ${said}, came for turn ${frame.turnId}`)
      }
    } else if (frame.frame === 'ErrorFrame') say(frame.message)
  }
  if (heard.get(1n) !== wanted(1n)) say(`the greeting was ${JSON.stringify(heard.get(1n))}`)
  for (const [turn, { cut }] of turns) {
    if (!cut && heard.get(turn) !== wanted(turn)!.repeat(CHUNKS)) say(`turn ${turn} said ${JSON.stringify(heard.get(turn))}`)
  }
  return problems
}
