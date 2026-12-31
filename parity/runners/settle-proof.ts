/**
 * The proof that settling is stable: one hard case, run many times, must give one result, the right
 * one, every time.
 *
 *     node parity/runners/settle-proof.ts [REPEATS] [--rounds N]
 *
 * `--rounds N` uses a rule that only counts N rounds without visible activity. It must fail: that
 * shows the proof can. The exit code is 3 when any result was not the expected one: Node itself ends
 * with 1 when the script fails for another reason.
 */
import { scrypt } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { readCase, runCase, type CaseResult, type FrameCase } from './frames.ts'
import { loadSdk, type Sdk } from './scripted/sdk.ts'
import { SETTLE_RULE, type SettleRule } from './settle.ts'

export const rounds = async (n: number): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((resolve) => setImmediate(resolve))
}
export const awaits = async (n: number): Promise<void> => {
  for (let i = 0; i < n; i++) await null
}
export const slowHash = (cost: number): Promise<unknown> =>
  new Promise((resolve, reject) => scrypt('p', 'salt', 16, { N: cost, maxmem: 1 << 30 }, (e, key) => (e ? reject(e) : resolve(key))))

/** The exit code of a proof that found a wrong result. CI looks for exactly this one. */
const CAUGHT = 3

/** The rule that does not follow the work, only what shows. */
export const weakRule = (quietRounds: number): SettleRule => ({ ...SETTLE_RULE, quietRounds, watchWork: false })

/**
 * One session that does everything that makes settling hard, then shows it on the wire: after each
 * kind of hidden work it sends a message. Too early a "settled" puts a message in the wrong step.
 */
export const HARD: FrameCase = readCase(
  `{"name": "hard",
    "brain": {
      "greet": {"*": [{"do": "return", "text": "Hello"}]},
      "message": {"long": [{"do": "say", "text": "a"}, {"do": "start"}, {"do": "chunk", "text": "b"}, {"do": "await_cut"}],
                  "slow": [{"do": "say", "text": "c"}, {"do": "cancel_speech"}, {"do": "say", "text": "d"}]}},
    "steps": [
      {"send": {"session_start": {"session_id": "s", "turn_id": 1, "wire_version": 3, "capabilities": ["CAPABILITY_SPEECH_CANCEL"]}}},
      {"send": {"user_message": {"turn_id": 2, "text": "long"}}},
      {"send": {"interruption": {"through_turn": 2}}},
      {"send": {"user_message": {"turn_id": 3, "text": "slow"}}},
      {"advance_ms": 9999},
      {"advance_ms": 1},
      {"send": {"rtvi": {"type": "RTVI_TYPE_CLIENT_MESSAGE", "data": "{}", "id": "last"}}},
      {"close": true}]}`,
  'hard',
)

const hidden: (() => Promise<unknown>)[] = [
  () => awaits(500),
  () => rounds(12),
  () => readFile(import.meta.filename),
  () => slowHash(2 ** 10),
]

const sdk = await loadSdk()
sdk.silence()

/** Before every message to the brain, and in its last hook, the hidden work, each part shown. */
const hardSdk: Sdk = {
  ...sdk,
  runSession: (socket, options, internals) =>
    sdk.runSession(
      socket,
      {
        ...options,
        brain: (identity) => {
          const brain = options.brain(identity)
          brain.onRtvi = async (session) => {
            for (const [i, work] of hidden.entries()) {
              await work()
              session.sendRtvi('server-message', { after: i })
            }
          }
          const speak = brain.onUserMessage.bind(brain)
          brain.onUserMessage = async function* (session, msg, turn) {
            for (const work of hidden) await work()
            yield* speak(session, msg, turn) as AsyncIterable<never>
          }
          return brain
        },
      },
      internals,
    ),
}

const speech = (id: string, turn: string, ...texts: string[]): object[] => [
  { speech_start: { speech_id: id, turn_id: turn } },
  ...texts.map((text) => ({ speech_chunk: { speech_id: id, text } })),
]
const end = (id: string): object => ({ speech_end: { speech_id: id } })

/** Written by hand from what each step must cause: 1,000 equal results could all be wrong. */
export const WANT: CaseResult = {
  name: 'hard',
  steps: [
    {
      frames: [...speech('1', '1', 'Hello'), end('1')],
      log: ['[session_start] called init={} capabilities=["speech_cancel"]', '[greet] called'],
    },
    {
      frames: [...speech('2', '2', 'a'), end('2'), ...speech('3', '2', 'b')],
      log: ['[message long] called language=""', '[message long] start -> 2', '[message long] start -> 3'],
    },
    { frames: [], log: ['[message long] cut'] },
    {
      frames: [...speech('4', '3', 'c'), end('4'), { speech_cancel: { speech_id: '4' } }],
      log: ['[message slow] called language=""', '[message slow] start -> 4'],
    },
    { frames: [], log: [] },
    {
      frames: [...speech('5', '3', 'd'), end('5')],
      log: [
        '[message slow] cancel_speech 4 !Timeout: cancel_speech: Voqalize did not finalize speech 4 within 10s',
        '[message slow] start -> 5',
      ],
    },
    {
      frames: hidden.map((_, i) => ({ rtvi: { type: 'RTVI_TYPE_SERVER_MESSAGE', data: `{"after":${i}}` } })),
      log: [],
    },
    { frames: [], log: ['[session_end] called'], returned: true },
  ],
  ended: 'ok',
}

/** The different results of `n` runs, with how often each came. */
export async function outcomes(n: number, rule?: SettleRule): Promise<Map<string, number>> {
  const seen = new Map<string, number>()
  for (let i = 0; i < n; i++) {
    const text = JSON.stringify(await runCase(hardSdk, HARD, rule))
    seen.set(text, (seen.get(text) ?? 0) + 1)
  }
  return seen
}


async function main(): Promise<number> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { rounds: { type: 'string' } } })
  const repeats = Number(positionals[0] ?? 1_000)
  if (!Number.isInteger(repeats) || repeats < 1) throw new Error('REPEATS must be a whole number above 0')
  const quiet = values.rounds === undefined ? null : Number(values.rounds)
  if (quiet !== null && (!Number.isInteger(quiet) || quiet < 1)) throw new Error('--rounds must be a whole number above 0')
  const began = performance.now()
  const seen = await outcomes(repeats, quiet === null ? SETTLE_RULE : weakRule(quiet))
  const right = seen.get(JSON.stringify(WANT)) ?? 0
  const seconds = ((performance.now() - began) / 1_000).toFixed(1)
  console.log(`${repeats} runs in ${seconds} s: ${seen.size} different result(s), ${right} as expected`)
  for (const [text, times] of seen) if (text !== JSON.stringify(WANT)) console.log(`${times} x ${text.slice(0, 2_000)}`)
  return right === repeats ? 0 : CAUGHT
}

if (import.meta.main) process.exitCode = await main()
