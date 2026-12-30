/**
 * Python's `direct/test_run_session_handoff.py`: `runSession` over a socket in memory, with no server.
 *
 * Not here:
 * - `test_kid_picks_the_named_key_…` and `test_key_id_of_the_embedded_production_key_is_stable`: with
 *   the token's own tests.
 * - `test_reading_session_tenant_id_says_to_use_agent_id`: it is for brains written before Python's
 *   0.16. This SDK has none, and `tenantId` never existed. That it is not there is tested below.
 * - `test_without_expect_agent_any_agent_still_runs`: `expectAgent` is required here. The test below
 *   shows that a session without it is refused.
 */
import { randomUUID } from 'node:crypto'
import { expect, test } from 'vitest'
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type Session, type Speaking, type UserMessage } from '../../src/index.ts'
import { SessionRejected } from '../../src/errors.ts'
import type { RunSessionOptions } from '../../src/hosting/options.ts'
import { runSession } from '../../src/hosting/run-session.ts'
import { SessionStartFrame, UserMessageFrame } from '../../src/wire/frames.ts'
import { Endpoint, VoiceSide } from '../support/net.ts'
import { bearer, makeKeys } from '../support/token.ts'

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

/** Greets with what its session says it was signed for. */
class IdentityBrain extends EchoBrain {
  override greet(session?: Session): string {
    return `for ${session!.agentId}`
  }
}

type Rest = RunSessionOptions extends infer O ? (O extends unknown ? Omit<O, 'brain' | 'sessionId'> : never) : never

/** Runs one session up to its greeting, closes the socket, and gives the text back. */
async function greeting(sessionId: string, options: Rest): Promise<string> {
  const [mine, theirs] = Endpoint.pair()
  const over = runSession(mine, { brain: () => new IdentityBrain(), sessionId, ...options })
  const voice = new VoiceSide(theirs)
  await voice.send(new SessionStartFrame({ turnId: 1n, sessionId }))
  const text = await voice.textContaining('for ')
  theirs.close()
  await over
  return text
}

const mine = makeKeys()
const others = makeKeys()
const build = () => new EchoBrain()

test('run session handoff greeting and echo', async () => {
  const [socket, theirs] = Endpoint.pair()
  const sessionId = randomUUID()
  const over = runSession(socket, { brain: build, sessionId, allowUnverified: true })
  const voice = new VoiceSide(theirs)
  await voice.send(new SessionStartFrame({ turnId: 1n, sessionId }))
  expect(await voice.textContaining('hi there')).toBe('hi there')
  await voice.send(new UserMessageFrame({ turnId: 2n, text: 'ping' }))
  expect(await voice.textContaining('echo: ')).toBe('echo: ping')
  theirs.close()
  await over
})

test('run session rejects bad token before running', async () => {
  const sessionId = randomUUID()
  let built = false
  const brain = () => ((built = true), new EchoBrain())
  const token = bearer(others, sessionId, { agent_id: 'mine' })
  const [socket] = Endpoint.pair()
  const over = runSession(socket, { brain, sessionId, token, publicKeys: mine.publicPem, expectAgent: 'mine' })
  await expect(over).rejects.toThrow(SessionRejected)
  expect(built).toBe(false)
})

test('run session accepts valid token', async () => {
  const sessionId = randomUUID()
  const token = bearer(mine, sessionId, { agent_id: 'mine' })
  expect(await greeting(sessionId, { token, publicKeys: mine.publicPem, expectAgent: 'mine' })).toBe('for mine')
})

test('run session defaults to the embedded voqalize keys', async () => {
  const sessionId = randomUUID()
  for (const token of [undefined, bearer(mine, sessionId, { agent_id: 'mine' })]) {
    const [socket] = Endpoint.pair()
    const over = runSession(socket, { brain: build, sessionId, token, expectAgent: 'mine' })
    await expect(over).rejects.toThrow(SessionRejected)
  }
})

test('expect agent refuses a token for another agent', async () => {
  const sessionId = randomUUID()
  const [socket] = Endpoint.pair()
  const token = bearer(mine, sessionId, { agent_id: 'agent-stranger', organization_id: 't-other' })
  const over = runSession(socket, { brain: build, sessionId, token, publicKeys: mine.publicPem, expectAgent: 'agent-mine' })
  const error: unknown = await over.catch((e: unknown) => e)
  expect(error).toBeInstanceOf(SessionRejected)
  expect((error as Error).message).toContain('another agent')
})

test('expect agent takes a list', async () => {
  const sessionId = randomUUID()
  const token = bearer(mine, sessionId, { agent_id: 'agent-b' })
  const expectAgent = ['agent-a', 'agent-b']
  expect(await greeting(sessionId, { token, publicKeys: mine.publicPem, expectAgent })).toBe('for agent-b')
})

test('an empty expect agent is a mistake not accept all', async () => {
  for (const expectAgent of [[], '', ['']]) {
    const [socket] = Endpoint.pair()
    const over = runSession(socket, { brain: build, sessionId: 's', allowUnverified: true, expectAgent })
    await expect(over).rejects.toThrow(/expectAgent/)
  }
})

test('without expectAgent a session is refused, and so is anything but true for allowUnverified', async () => {
  for (const extra of [{}, { allowUnverified: 'false' }, { allowUnverified: 1 }]) {
    const [socket] = Endpoint.pair()
    const options = { brain: build, sessionId: 's', ...extra } as unknown as RunSessionOptions
    await expect(runSession(socket, options)).rejects.toThrow('expectAgent is required')
  }
})

test('no key at all is a mistake', async () => {
  for (const publicKeys of [[], '', [' ']]) {
    const [socket] = Endpoint.pair()
    const over = runSession(socket, { brain: build, sessionId: 's', expectAgent: 'mine', publicKeys })
    await expect(over).rejects.toThrow(/publicKeys was empty/)
  }
})

test('unverified sessions carry no identity', async () => {
  expect(await greeting(randomUUID(), { allowUnverified: true })).toBe('for null')
})

test('the session exposes no account', async () => {
  let seen: Session | undefined
  class Looking extends EchoBrain {
    override onSessionStart(session: Session): void {
      seen = session
    }
  }
  const [socket, theirs] = Endpoint.pair()
  const over = runSession(socket, { brain: () => new Looking(), sessionId: 's', allowUnverified: true })
  const voice = new VoiceSide(theirs)
  await voice.send(new SessionStartFrame({ turnId: 1n, sessionId: 's' }))
  await voice.textContaining('hi there')
  theirs.close()
  await over
  for (const name of ['organizationId', 'organization_id', 'tenantId', 'tenant_id']) expect(name in seen!).toBe(false)
})

test.each([
  ['both-claims', { organization_id: 'o-1', tenant_id: 'o-1' }],
  ['organization-only', { organization_id: 'o-1' }],
  ['tenant-only', { tenant_id: 'o-1' }],
])('the session is identified by agent id whatever the account claims: %s', async (_name, account) => {
  const sessionId = randomUUID()
  const token = bearer(mine, sessionId, { agent_id: 'agent-mine', ...account })
  expect(await greeting(sessionId, { token, publicKeys: mine.publicPem, expectAgent: 'agent-mine' })).toBe('for agent-mine')
})
