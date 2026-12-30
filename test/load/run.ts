/**
 * Many calls at once in one process. Checks that no word of a call reaches another one, that a cut
 * turn is silent at once, that the time to the first word stays steady, and that the process holds
 * nothing of a call once it is over.
 *
 *     node test/load/run.ts [--calls 100] [--turns 24] [--rounds 3]
 */
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { EndFrame } from '../../src/wire/index.ts'
import { Caller } from '../support/caller.ts'
import type { Holds, ToRunner } from './server.ts'

const { values } = parseArgs({
  options: {
    calls: { type: 'string', default: '100' },
    turns: { type: 'string', default: '24' },
    rounds: { type: 'string', default: '3' },
  },
})
const [CALLS, TURNS, ROUNDS] = [Number(values.calls), Number(values.turns), Number(values.rounds)]
/** What one call may leave behind on average: less than the smallest session would. */
const LEFT_PER_CALL_BYTES = 4 * 1024
/** Later turns may take this much longer to begin than the first ones, for a busy machine. */
const STEADY = { factor: 3, plusMs: 50 }

/** 99% of the interruptions must have silenced their turn by then. */
const SILENT_MS = 5

const problems: string[] = []
const check = (ok: boolean, problem: string): void => {
  if (!ok) problems.push(problem)
}

/** One call: some turns are talked over, and it ends in one of three ways. Returns ms to the first word, by turn. */
async function call(url: string, name: string, index: number): Promise<number[]> {
  const caller = await Caller.start(url, name)
  const waits: number[] = []
  await caller.until(() => caller.chunks().length > 0, 'the greeting came')
  const wanted = new Map<bigint, string>()
  for (let i = 0; i < TURNS; i++) {
    const cut = (i + index) % 3 === 0
    const text = `${cut && i % 2 === 0 ? 'flood' : 't'}${i}`
    const started = performance.now()
    const turn = caller.say(text)
    wanted.set(turn, text)
    await caller.until(() => caller.words(turn) !== '', `turn ${turn} begins`)
    waits.push(performance.now() - started)
    if (cut) caller.interrupt()
    else {
      const words = await caller.answered(turn)
      check(words === `${name} ${text} `.repeat(8), `${name}: turn ${turn} said ${JSON.stringify(words)}`)
    }
  }
  check(caller.words(1n) === `${name} greeting `, `${name}: the greeting was ${JSON.stringify(caller.words(1n))}`)
  for (const frame of caller.frames) {
    if (frame.frame === 'SpeechStartFrame') check(frame.turnId === 1n || wanted.has(frame.turnId), `${name}: speech for turn ${frame.turnId}`)
    if (frame.frame === 'SpeechChunkFrame') check(frame.text.startsWith(`${name} `), `${name}: heard ${JSON.stringify(frame.text)}`)
    if (frame.frame === 'RTVIFrame') {
      const { caller: from, said } = frame.data as { caller: string; said: string }
      check(from === name && frame.turnId !== null && wanted.get(frame.turnId) === said, `${name}: a message of ${from}, ${said}, came for turn ${frame.turnId}`)
    }
    if (frame.frame === 'ErrorFrame') problems.push(`${name}: ${frame.message}`)
  }
  if (index % 3 === 0) await caller.hangUp()
  else if (index % 3 === 1) caller.ws.terminate()
  else caller.send(new EndFrame())
  await caller.until(() => caller.closed !== null, 'the call is over')
  return waits
}

const middle = (numbers: number[], at = 0.5): number =>
  numbers.toSorted((a, b) => a - b)[Math.floor((numbers.length - 1) * at)] ?? 0

const server = fork(join(import.meta.dirname, 'server.ts'), { execArgv: ['--expose-gc'] })
const exited = once(server, 'exit')
const answer = async (): Promise<ToRunner> => ((await once(server, 'message')) as [ToRunner])[0]
const { port } = (await answer()) as { port: number }

const seen = { ms: [] as number[], late: 0 }
/** What it holds when all calls have ended. A session has up to five seconds for its end. */
async function holds(made: number): Promise<Holds> {
  const limit = performance.now() + 6_000
  while (true) {
    const next = answer()
    server.send('measure')
    const now = (await next) as Holds
    seen.ms.push(...now.silences.ms)
    seen.late += now.silences.late
    if (now.brains.ended === made || performance.now() > limit) return now
  }
}

const before = await holds(0)
const after: Omit<Holds, 'loopDelayMs'>[] = []
for (let round = 0; round < ROUNDS; round++) {
  const started = performance.now()
  const waits = await Promise.all(
    Array.from({ length: CALLS }, (_, i) => call(`ws://127.0.0.1:${port}/brain`, `r${round}c${i}`, i)),
  )
  const seconds = (performance.now() - started) / 1000
  const third = Math.ceil(TURNS / 3)
  const [first, last] = [waits.flatMap((w) => w.slice(0, third)), waits.flatMap((w) => w.slice(-third))]
  const { loopDelayMs: [late, latest], ...now } = await holds((round + 1) * CALLS)
  after.push(now)
  console.log(
    `round ${round + 1}: ${CALLS} calls of ${TURNS} turns in ${seconds.toFixed(1)} s; first word after ` +
      `${middle(first).toFixed(1)} ms at the start and ${middle(last).toFixed(1)} ms at the end (95%: ${middle(waits.flat(), 0.95).toFixed(1)} ms); ` +
      `the event loop was ${late.toFixed(1)} ms late (99%: ${latest.toFixed(1)} ms); heap ${(now.heapBytes / 1e6).toFixed(2)} MB`,
  )
  check(middle(last) <= middle(first) * STEADY.factor + STEADY.plusMs, `round ${round + 1}: the first word came later and later`)
  check(now.brains.made === (round + 1) * CALLS, `${now.brains.made} brains were made for ${(round + 1) * CALLS} calls`)
  check(now.brains.ended === now.brains.made, `${now.brains.made - now.brains.ended} calls never had their onSessionEnd`)
  console.log(`  it holds ${JSON.stringify(now.resources)} and ${now.listeners} listeners; at the start ${JSON.stringify(before.resources)} and ${before.listeners}`)
  check(isDeepStrictEqual(now.resources, before.resources), `round ${round + 1}: it holds ${JSON.stringify(now.resources)}, and at the start ${JSON.stringify(before.resources)}`)
  check(now.listeners === before.listeners, `round ${round + 1}: ${now.listeners} listeners, and at the start ${before.listeners}`)
}
// The first round also fills caches and compiles code; what the later ones add is a leak.
const [settled, end] = [after[0], after.at(-1)]
if (settled !== undefined && end !== undefined && ROUNDS > 1) {
  const left = (end.heapBytes - settled.heapBytes) / (CALLS * (ROUNDS - 1))
  console.log(`each call of the later rounds left ${left.toFixed(0)} bytes`)
  check(left < LEFT_PER_CALL_BYTES, `each call leaves ${left.toFixed(0)} bytes behind`)
}
console.log(
  `${seen.ms.length} interruptions of a turn that spoke (${seen.late} more came too late): silent after ${middle(seen.ms).toFixed(2)} ms, ` +
    `99% within ${middle(seen.ms, 0.99).toFixed(2)} ms, all within ${Math.max(...seen.ms).toFixed(2)} ms`,
)
check(middle(seen.ms, 0.99) <= SILENT_MS, `99% of the cut turns were silent only after ${middle(seen.ms, 0.99).toFixed(2)} ms, want ${SILENT_MS}`)
check(seen.ms.length >= (CALLS * TURNS * ROUNDS) / 6, `only ${seen.ms.length} interruptions came while a turn spoke`)
server.send('stop')
const [code] = (await exited) as [number | null]
check(code === 0, `the server ended with ${code}`)

for (const problem of problems.slice(0, 20)) console.error(`load: ${problem}`)
if (problems.length > 0) {
  console.error(`load: ${problems.length} problems`)
  process.exitCode = 1
}
