/** What a stranger can choose, such as the id in the URL, may not forge a line of the log. */
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { attachWith } from '../../src/hosting/attach.ts'
import { runSession } from '../../src/hosting/run-session.ts'
import { verifyToken } from '../../src/hosting/token.ts'
import { Brain, configureLogging, SpeechStart, type Speaking } from '../../src/index.ts'
import { runInCall } from '../../src/internal/context.ts'
import { idForLog, oneLine } from '../../src/internal/log-text.ts'
import { log, setLogSink } from '../../src/internal/logger.ts'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import { WebSocket } from 'ws'
import { Endpoint, httpServer, until } from '../support/net.ts'
import { bearer, makeKeys } from '../support/token.ts'

const BREAKS = ['\n', '\r', '\x0b', '\x0c', '\x1c', '\x1d', '\x1e', '\x85', '\u2028', '\u2029', '\x1b', '\x9b', '\x00', '\x7f']
const EVIL = `x${BREAKS.join('')}18:00 ERROR forged`
const ANY_BREAK = /[\p{Cc}\p{Zl}\p{Zp}]/u

class Quiet extends Brain {
  override async *onUserMessage(): Speaking {
    yield new SpeechStart()
  }
}

let written: string[]
beforeEach(() => {
  written = []
  vi.spyOn(process.stderr, 'write').mockImplementation((text) => (written.push(String(text)), true))
})
afterEach(() => {
  vi.restoreAllMocks()
  setLogSink(null)
})

const FORMATS: [string, () => void][] = [
  ['before configureLogging', () => setLogSink(null)],
  ['text', () => configureLogging()],
  ['JSON', () => configureLogging({ jsonLogs: true })],
]

test.each(FORMATS)('one line stays one line, with the id cut and escaped: %s', (_name, configure) => {
  configure()
  for (const id of [EVIL, `${EVIL}${'y'.repeat(12_000)}`]) {
    written = []
    runInCall({ sessionId: id, agentId: null, turnId: null, turn: null }, () => log.info(`about ${id.slice(0, 50)}`))
    expect(written).toHaveLength(1)
    expect(written[0]!.slice(0, -1)).not.toMatch(ANY_BREAK)
    expect(written[0]!.length).toBeLessThan(700)
  }
})

test('ordinary ids and messages look as they are', () => {
  for (const id of ['4d6d3f0e-6f0c-4d9f-8b0b-0d4c1f6f2a11', 's', 'caller 12', "it's", 'über-日本-😀']) expect(idForLog(id)).toBe(id)
  expect(idForLog('a\nb\u2028\u{e0001}')).toBe('a\\nb\\u2028\\U000e0001')
  expect(idForLog('z'.repeat(12_000))).toBe(`${'z'.repeat(100)}... (12000 characters)`)
  expect(oneLine('naïve “quotes” \\n नमस्ते')).toBe('naïve “quotes” \\n नमस्ते')
})

test.each(FORMATS)('a refused caller can forge nothing, whatever it sends: %s', async (_name, configure) => {
  configure()
  const keys = makeKeys()
  const id = `${EVIL}${'y'.repeat(2_000)}`
  const agent = `${EVIL}${'z'.repeat(2_000)}`
  const { server, port } = await httpServer()
  const clock = new FakeClock()
  attachWith(server, { path: '/b', brain: () => new Quiet(), expectAgent: 'mine', publicKeys: keys.publicPem }, { clock })
  const now = clock.wall()
  const tokens = [
    [undefined, 'unauthorized session'],
    ['Bearer nonsense', 'unauthorized session'],
    [bearer(keys, 'another', { agent_id: 'mine' }, now), 'token sub != session id'],
    [bearer(keys, id, { agent_id: agent }, now), 'token is for agent'],
  ] as const
  for (const [token, reason] of tokens) {
    written = []
    const headers = token === undefined ? {} : { Authorization: token }
    const ws = new WebSocket(`ws://127.0.0.1:${port}/b?session_id=${encodeURIComponent(id)}`, { headers })
    onTestFinished(() => ws.terminate())
    let code = 0
    ws.on('error', () => {})
    ws.on('close', (given) => void (code = given))
    await until(() => code !== 0)
    expect(code).toBe(4000)
    expect(written.join('')).toContain(reason)
    for (const line of written) {
      expect(line.slice(0, -1)).not.toMatch(ANY_BREAK)
      expect(line.length).toBeLessThan(700)
    }
  }
})

test('what is thrown to the customer, who may log it, is safe too', async () => {
  const [socket] = Endpoint.pair()
  const over = runSession(socket, { brain: () => new Quiet(), sessionId: `${EVIL}${'y'.repeat(5_000)}`, expectAgent: 'mine' })
  const { message } = (await over.catch((error: unknown) => error)) as Error
  expect(message).not.toMatch(ANY_BREAK)
  expect(message.length).toBeLessThan(400)
})

test('the id itself does not change: the token is checked against all of it, and the brain sees it', async () => {
  const keys = makeKeys()
  const claims = verifyToken(bearer(keys, EVIL), EVIL, { publicKeys: [keys.publicPem], allowUnverified: false })
  expect(claims?.['sub']).toBe(EVIL)
})
