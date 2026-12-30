/**
 * Python's `direct/test_direct_end_to_end.py`: a real server, a real socket and the voice side's own
 * `Wire`. Python uses its test server `BrainServer`; here it is `attach` on a `node:http` server.
 *
 * Not here:
 * - `test_embedded_voqalize_keys_present_and_valid`: with the tests of the token.
 * - the two `test_brain_server_…`: `BrainServer` is part of the conformance kit, which comes in phase 3.
 *   What the second one checks, the agent of the token, is also checked here with `attach`.
 */
import { randomUUID } from 'node:crypto'
import { expect, onTestFinished, test } from 'vitest'
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type Session, type Speaking, type Turn, type UserMessage } from '../../src/index.ts'
import { attach } from '../../src/hosting/attach.ts'
import type { AttachOptions } from '../../src/hosting/options.ts'
import { PermanentClose } from '../../src/wire/errors.ts'
import { InterruptionFrame, SessionStartFrame, UserMessageFrame } from '../../src/wire/frames.ts'
import { Wire } from '../../src/wire/transport.ts'
import { httpServer, quiet, until, VoiceSide } from '../support/net.ts'
import { bearer, makeKeys } from '../support/token.ts'

/** Greets, and repeats what the user says. */
class EchoBrain extends Brain {
  override greet(): string {
    return 'hi there'
  }
  override async *onUserMessage(_session: Session, msg: UserMessage): Speaking {
    yield new SpeechStart()
    yield new SpeechChunk(`echo: ${msg.text}`)
    yield new SpeechEnd()
  }
}

type Rest = AttachOptions extends infer O ? (O extends unknown ? Omit<O, 'brain' | 'path'> : never) : never

async function serveBrain(brain: () => Brain, options: Rest): Promise<number> {
  const { server, port } = await httpServer()
  attach(server, { path: '/', brain, ...options })
  return port
}

async function connect(port: number, sessionId: string, authorization?: string) {
  const headers = authorization === undefined ? {} : { Authorization: authorization }
  const wire = new Wire({ url: `ws://127.0.0.1:${port}?session_id=${sessionId}`, headers })
  onTestFinished(() => wire.close())
  await wire.start()
  return { wire, voice: new VoiceSide(wire) }
}

test('direct round trip greeting and echo', async () => {
  const port = await serveBrain(() => new EchoBrain(), { allowUnverified: true })
  const sessionId = randomUUID()
  const { voice } = await connect(port, sessionId)
  await voice.send(new SessionStartFrame({ turnId: 1n, sessionId }))
  expect(await voice.textContaining('hi there')).toBe('hi there')
  await voice.send(new UserMessageFrame({ turnId: 2n, text: 'ping' }))
  expect(await voice.textContaining('echo: ')).toBe('echo: ping')
})

test('direct interruption cancels the turn it names', async () => {
  const goOn = Promise.withResolvers<void>()
  let turn: Turn | undefined
  let finished = false
  class SlowBrain extends EchoBrain {
    override async *onUserMessage(_session: Session, msg: UserMessage, given?: Turn): Speaking {
      if (msg.text !== 'hello') {
        yield new SpeechStart()
        yield new SpeechChunk('the next turn')
        return
      }
      turn = given
      try {
        yield new SpeechStart()
        await goOn.promise
        yield new SpeechChunk('you should never hear this')
      } finally {
        finished = true
      }
    }
  }
  const port = await serveBrain(() => new SlowBrain(), { allowUnverified: true })
  const sessionId = randomUUID()
  const { voice } = await connect(port, sessionId)
  await voice.send(new SessionStartFrame({ turnId: 1n, sessionId }))
  await voice.send(new UserMessageFrame({ turnId: 2n, text: 'hello' }))
  await voice.collectUntil((frames) => frames.some((f) => f.frame === 'SpeechStartFrame' && f.turnId === 2n))
  await voice.send(new InterruptionFrame({ throughTurn: 2n }))
  await until(() => turn!.signal.aborted)
  goOn.resolve() // the brain takes no notice of its signal, and speaks on
  await until(() => finished)
  await quiet()
  // The next turn is answered, and between the two there is neither the cut speech nor an answer to the interruption.
  await voice.send(new UserMessageFrame({ turnId: 3n, text: 'ping' }))
  const frames = await voice.collectUntil((f) => f.some((g) => g.frame === 'SpeechChunkFrame'))
  expect(frames.some((f) => f.frame === 'InterruptionFrame')).toBe(false)
  expect(frames.flatMap((f) => (f.frame === 'SpeechChunkFrame' ? [f.text] : []))).toEqual(['the next turn'])
})

test('direct idle interruption leaves the session live', async () => {
  const port = await serveBrain(() => new EchoBrain(), { allowUnverified: true })
  const sessionId = randomUUID()
  const { voice } = await connect(port, sessionId)
  await voice.send(new SessionStartFrame({ turnId: 1n, sessionId }))
  await voice.textContaining('hi there')
  await voice.send(new InterruptionFrame({ throughTurn: 1n }))
  await voice.send(new UserMessageFrame({ turnId: 2n, text: 'ping' }))
  expect(await voice.textContaining('echo: ')).toBe('echo: ping')
})

test('direct auth accepts valid token rejects bad', async () => {
  const keys = makeKeys()
  const port = await serveBrain(() => new EchoBrain(), { publicKeys: keys.publicPem, expectAgent: 'mine' })
  const good = randomUUID()
  const { voice } = await connect(port, good, bearer(keys, good, { agent_id: 'mine' }))
  await voice.send(new SessionStartFrame({ turnId: 1n, sessionId: good }))
  expect(await voice.textContaining('hi there')).toBe('hi there')

  const bad = randomUUID()
  const refused = {
    'another key': bearer(makeKeys(), bad, { agent_id: 'mine' }),
    'another agent': bearer(keys, bad, { agent_id: 'theirs' }),
    'another session': bearer(keys, good, { agent_id: 'mine' }),
    'no token': undefined,
  }
  for (const [why, token] of Object.entries(refused)) {
    // The server accepts and then closes, so it may show at the start or at the first message.
    const attempt = connect(port, bad, token).then(({ wire }) => wire.recv())
    await expect(attempt, why).rejects.toThrow(PermanentClose)
  }
})
