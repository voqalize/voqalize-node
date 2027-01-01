/** How the kit reaches a brain: the URL, the token, and what it says of a connection that fails. Over real sockets. */
import dns from 'node:dns'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { expect, onTestFinished, test, vi } from 'vitest'
import { DirectConnection, generateKeypair, mintTokenAt, mintVoqalizeToken } from '../../src/conformance/connection.ts'
import { ConnectionClosed } from '../../src/conformance/errors.ts'
import { brainServer, CATALOG, ConformanceBrain } from '../../src/conformance/index.ts'
import { runSuiteWith } from '../../src/conformance/report.ts'
import { keyId, verifyTokenAt } from '../../src/hosting/token.ts'
import { verifyToken } from '../../src/index.ts'
import { FakeClock, FAKE_EPOCH_MS } from '../../parity/runners/fake/clock.ts'
import { python } from '../support/kit-texts.ts'
import { advance, fireNext, httpServer, quiet, silentServer, socketServer, until, watch } from '../support/net.ts'

const open = async (url: string, clock = new FakeClock()): Promise<DirectConnection> => {
  const connection = DirectConnection.withClock(clock, url, 's', { token: null })
  await connection.connect()
  onTestFinished(() => connection.close())
  return connection
}

test("the URL is written as Python writes it", () => {
  for (const { url, dialled } of python.urls) {
    expect(new DirectConnection(url, 'conf-1 é~*', { token: null }).url).toBe(dialled)
  }
})

test("a closed connection reads as in Python", () => {
  for (const { code, reason, closedHere, name, text } of python.closes) {
    const error = new ConnectionClosed({ code: code ?? 1006, reason, failure: null }, closedHere)
    expect([error.name, error.message, error.code]).toEqual([name, text, code])
  }
  const broken = new ConnectionClosed({ code: 1006, reason: '', failure: new Error('Invalid WebSocket frame') }, false)
  expect(broken.message).toBe('no close frame received or sent: Invalid WebSocket frame')
})

// ─── The token ───────────────────────────────────────────────────────────────

const KEYS = generateKeypair()
const part = (token: string, i: number): unknown => JSON.parse(Buffer.from(token.split('.')[i]!, 'base64url').toString())

test('a token has the claims that Voqalize signs, and the SDK takes it', () => {
  const clock = new FakeClock()
  clock.moveTo(1_999.5)
  const token = mintTokenAt({ privateKeyPem: KEYS.privatePem, sessionId: 's', agentId: 'a' }, clock)
  const now = FAKE_EPOCH_MS / 1000 + 1
  expect(part(token, 0)).toEqual({ alg: 'RS256', typ: 'JWT', kid: keyId(KEYS.publicPem) })
  expect(part(token, 1)).toEqual({
    iss: 'pygato', aud: 'brain', sub: 's', kind: 'pygato', agent_id: 'a', organization_id: 'organization_conformance', iat: now, exp: now + 60,
  })
  const rules = { publicKeys: [KEYS.publicPem], allowUnverified: false }
  expect(verifyTokenAt(token, 's', rules, clock)).toMatchObject({ agent_id: 'a' })
  clock.moveTo(61_000)
  expect(verifyTokenAt(token, 's', rules, clock)).toBeNull()
})

test('a token of the public function is good now, and as long as it was told', () => {
  const rules = { publicKeys: [KEYS.publicPem], allowUnverified: false }
  const mint = (ttlMs?: number) => mintVoqalizeToken({ privateKeyPem: KEYS.privatePem, sessionId: 's', agentId: 'a', ttlMs })
  expect(verifyToken(mint(), 's', rules)).not.toBeNull()
  expect(verifyToken(mint(-1_000), 's', rules)).toBeNull()
  expect(verifyToken(mint(), 's', { ...rules, publicKeys: [generateKeypair().publicPem] })).toBeNull()
})

test('a key that cannot sign is refused, and never told', () => {
  const mint = (privateKeyPem: string) => () => mintVoqalizeToken({ privateKeyPem, sessionId: 's', agentId: 'a' })
  expect(mint(KEYS.publicPem)).toThrow('privateKeyPem must be a private key as PEM text')
  const elliptic = '-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIAABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f\n-----END PRIVATE KEY-----\n'
  expect(mint(elliptic)).toThrow('privateKeyPem must be an RSA key')
})

// ─── The socket ──────────────────────────────────────────────────────────────

test('it sends the token as a header, and messages both ways in their order', async () => {
  const got: unknown[] = []
  let authorization: string | undefined
  const { url } = await socketServer((ws, headers) => {
    authorization = headers.authorization
    ws.on('message', (data: Buffer, isBinary) => {
      got.push([data.toString(), isBinary])
      ws.send(data)
      if (got.length === 3) ws.send('a text')
    })
  })
  const connection = DirectConnection.withClock(new FakeClock(), url, 's', { token: 't' })
  await connection.connect()
  await Promise.all(['a', 'b', 'c'].map((text) => connection.sendPayload(Buffer.from(text))))
  const back: string[] = []
  for (let i = 0; i < 4; i++) back.push(Buffer.from(await connection.recvPayload()).toString())
  expect(back).toEqual(['a', 'b', 'c', '']) // a text is no message
  expect(got).toEqual([['a', true], ['b', true], ['c', true]])
  expect(authorization).toBe('Bearer t')
  expect(connection.closeCode).toBeNull()
  await connection.close()
  await connection.close()
  expect(connection.closeCode).toBe(1000)
  await expect(connection.recvPayload()).rejects.toMatchObject({ name: 'ConnectionClosedOK', message: 'sent 1000 (OK); then received 1000 (OK)' })
})

test('what came before the close is read, and then it says how it was closed', async () => {
  const { url } = await socketServer((ws) => {
    ws.send(Buffer.from('last'))
    ws.close(4001, 'enough')
  })
  const connection = await open(url)
  expect(Buffer.from(await connection.recvPayload()).toString()).toBe('last')
  const closed = { name: 'ConnectionClosedError', message: 'received 4001 (private use) enough; then sent 4001 (private use) enough' }
  await expect(connection.recvPayload()).rejects.toMatchObject(closed)
  await expect(connection.sendPayload(Buffer.from('x'))).rejects.toMatchObject(closed)
  expect(connection.closeCode).toBe(4001)
  await connection.close() // too late to be the first
  await expect(connection.recvPayload()).rejects.toMatchObject(closed)
})

test('without a connection it says so, and has nothing to close', async () => {
  const connection = new DirectConnection('ws://127.0.0.1:1', 's', { token: null })
  await expect(connection.sendPayload(new Uint8Array(1))).rejects.toThrow('connect() first')
  await expect(connection.recvPayload()).rejects.toThrow('connect() first')
  await connection.close()
  expect(connection.closeCode).toBeNull()
})

/** A port where nobody listens. */
async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  await new Promise((resolve) => server.close(resolve))
  return port
}

/** The first scenario against what is at this URL. */
async function greetingAt(url: string, clock = new FakeClock()): Promise<string | null> {
  const report = await runSuiteWith(url, { privateKeyPem: null, only: ['greeting'] }, { clock })
  return report.results[0]!.error
}

test('nobody listens', async () => {
  const port = await freePort()
  expect(await greetingAt(`ws://127.0.0.1:${port}`)).toBe(`ConnectionError: cannot connect to the brain: connect ECONNREFUSED 127.0.0.1:${port}`)
  // A name with two addresses: Node gives an error without a message, with the error of each in a list.
  const both = [{ address: '127.0.0.1', family: 4 }, { address: '127.0.0.2', family: 4 }]
  const lookup = vi.spyOn(dns, 'lookup').mockImplementation(((_: string, __: object, done: (error: null, found: object[]) => void) => done(null, both)) as never)
  onTestFinished(() => lookup.mockRestore())
  expect(await greetingAt(`ws://two.example:${port}`)).toBe(
    `ConnectionError: cannot connect to the brain: connect ECONNREFUSED 127.0.0.1:${port}, connect ECONNREFUSED 127.0.0.2:${port}`,
  )
})

test("a URL that Python's client refuses is refused, http and https too, also where a brain answers", async () => {
  for (const { url, error } of python.badUrls) {
    const attempt = new DirectConnection(url, 's', { token: null }).connect()
    await expect(attempt, url).rejects.toMatchObject({ name: 'InvalidURI', message: error })
  }
  await using server = await brainServer(() => new ConformanceBrain(), { allowUnverified: true })
  const error = await greetingAt(server.url.replace('ws:', 'http:'))
  expect(error).toMatch(/^InvalidURI: http:.* isn't a valid URI: scheme isn't ws or wss$/)
})

test('a server that refuses with a status', async () => {
  const { server, port } = await httpServer()
  server.on('upgrade', (_request, socket) => socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'))
  expect(await greetingAt(`ws://127.0.0.1:${port}`)).toBe('InvalidStatus: server rejected WebSocket connection: HTTP 401')
})

test('a server that takes the connection and never answers: 10 s', async () => {
  const { server, port } = await httpServer()
  let asked = false
  server.on('upgrade', () => (asked = true))
  const clock = new FakeClock()
  const error = greetingAt(`ws://127.0.0.1:${port}`, clock)
  await until(() => asked)
  expect(fireNext(clock)).toBe(10_000)
  expect(await error).toBe('TimeoutError: timed out during opening handshake')
})

test('a brain that is frozen after the upgrade is left after the wait for the greeting and 10 s for its goodbye', async () => {
  const { url, sockets } = await silentServer()
  const clock = new FakeClock()
  const run = watch(greetingAt(url, clock))
  const error = greetingAt(url, clock)
  await until(() => sockets.length === 2)
  await quiet()
  await advance(clock, 3_000)
  await quiet()
  expect(run.state).toBe('pending')
  await advance(clock, 10_000)
  expect(await error).toBe('ConformanceError: brain did not greet on session start')
  await until(() => run.state === 'resolved')
})

test.each<[string, (socket: Duplex) => void, string]>([
  ['bytes that are no WebSocket', (socket) => {
    socket.once('data', () => socket.destroy()) // the kit's goodbye
    socket.write(Uint8Array.of(0xff, 0xff, 0xff))
  }, 'no close frame received or sent: Invalid WebSocket frame'],
  ['nothing, and is gone', (socket) => socket.destroy(), 'no close frame received or sent'],
])('a brain that sends %s', async (_, does, says) => {
  const { url, sockets } = await silentServer()
  const connection = await open(url)
  await until(() => sockets.length === 1)
  does(sockets[0]!)
  await expect(connection.recvPayload()).rejects.toMatchObject({ name: 'ConnectionClosedError', message: expect.stringContaining(says) as string })
  expect(connection.closeCode).toBe(1006)
})

test('a message above 1 MiB closes the connection, and the run goes on to the next scenario', async () => {
  const { url } = await socketServer((ws) => ws.send(new Uint8Array(1024 * 1024 + 1)))
  const connection = await open(url)
  await expect(connection.recvPayload()).rejects.toThrow('Max payload size exceeded')
  const names = CATALOG.filter((scenario) => !scenario.requiresReference).map(({ name }) => name)
  const report = await runSuiteWith(url, { privateKeyPem: KEYS.privatePem, includeReference: false }, { clock: new FakeClock() })
  expect(report.results.filter(({ skipped }) => !skipped).map(({ name, passed }) => [name, passed])).toEqual(names.map((name) => [name, false]))
})
