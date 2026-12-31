/** `BrainServer`. The first two are the tests of it in Python's `direct/test_direct_end_to_end.py`. */
import { randomUUID } from 'node:crypto'
import { connect } from 'node:net'
import { afterEach, beforeEach, expect, onTestFinished, test } from 'vitest'
import { WebSocket } from 'ws'
import {
  brainServer, BrainServer, DirectConnection, generateKeypair, mintVoqalizeToken, VoqalizeDriver, type BrainServerOptions,
} from '../../src/conformance/index.ts'
import { Brain } from '../../src/index.ts'
import { until } from '../support/net.ts'
import { captureLogs } from '../support/session.ts'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => void (logs = captureLogs()))
afterEach(() => logs.stop())

class Greeter extends Brain {
  ended = 0
  override greet(): string {
    return 'hi there'
  }
  override async onUserMessage(): Promise<void> {}
  override onSessionEnd(): void {
    this.ended++
  }
}

async function call(url: string, token: string | null = null, sessionId: string = randomUUID()): Promise<VoqalizeDriver> {
  const driver = new VoqalizeDriver(new DirectConnection(url, sessionId, { token }), { sessionId, quietForMs: 1 })
  await driver.open()
  onTestFinished(() => driver.close())
  return driver
}

test('brain server demands an explicit verification choice', () => {
  const expectAgent = 'a'
  for (const options of [{}, { expectAgent }, { publicKeys: [], expectAgent }, { publicKeys: ' ', expectAgent }, { allowUnverified: 'true' }]) {
    expect(() => new BrainServer(() => new Greeter(), options as unknown as BrainServerOptions)).toThrow('publicKeys')
  }
  // Unlike in Python, whose test server then takes a token for any agent.
  expect(() => new BrainServer(() => new Greeter(), { publicKeys: generateKeypair().publicPem } as unknown as BrainServerOptions)).toThrow('expectAgent')
  expect(() => new BrainServer(new Greeter() as never, { allowUnverified: true })).toThrow('a function that returns a new Brain')
  new BrainServer(() => new Greeter(), { allowUnverified: true })
})

test("brain server expect_agent closes another agent's session", async () => {
  const keys = generateKeypair()
  await using server = await brainServer(() => new Greeter(), { publicKeys: keys.publicPem, expectAgent: 'mine' })
  const [mine, theirs] = [randomUUID(), randomUUID()]
  const token = (sessionId: string, agentId: string) => mintVoqalizeToken({ privateKeyPem: keys.privatePem, sessionId, agentId })
  const good = await call(server.url, token(mine, 'mine'), mine)
  expect((await good.startSession())!.text).toBe('hi there')
  const bad = await call(server.url, token(theirs, 'theirs'), theirs)
  expect(await bad.waitClosed()).toBe(4000)
  expect(await (await call(server.url)).waitClosed()).toBe(4000)
})

test('it has a port and a URL once it listens, on any path', async () => {
  const server = new BrainServer(() => new Greeter(), { allowUnverified: true })
  expect(() => server.port).toThrow('BrainServer: not started')
  expect(() => server.url).toThrow('BrainServer: not started')
  await server.close() // nothing to close yet
  const port = await server.start()
  onTestFinished(() => server.close())
  expect([server.port, server.url]).toEqual([port, `ws://127.0.0.1:${port}`])
  await expect(server.start()).rejects.toThrow('started already')
  expect((await (await call(`${server.url}/any/path?a=1`)).startSession())!.text).toBe('hi there')
  const ws = new WebSocket(server.url)
  const code = await new Promise((resolve) => ws.once('close', resolve))
  expect(code).toBe(1008)
})

test('a port that is taken is an error of start', async () => {
  await using first = await brainServer(() => new Greeter(), { allowUnverified: true })
  await expect(brainServer(() => new Greeter(), { allowUnverified: true, port: first.port })).rejects.toThrow('EADDRINUSE')
})

test('it closes although someone has asked for nothing yet, or for half of it', async () => {
  const server = await brainServer(() => new Greeter(), { allowUnverified: true })
  const sockets = ['', 'GET / HTTP/1.1\r\nHost: x\r\n'].map((text) => {
    const socket = connect(server.port, '127.0.0.1')
    socket.on('error', () => {})
    socket.on('connect', () => socket.write(text))
    onTestFinished(() => void socket.destroy())
    return socket
  })
  const gone = Promise.all(sockets.map((socket) => new Promise((resolve) => socket.once('close', resolve))))
  const driver = await call(server.url)
  await driver.startSession()
  expect((await fetch(server.url.replace('ws:', 'http:'))).status).toBe(426)
  await server.close()
  await gone
  // A call is not cut off for it.
  expect(await driver.waitClosed()).toBe(1001)
})

test('each call has a brain of its own, and close ends them all and waits for their end', async () => {
  const brains: Greeter[] = []
  const server = await brainServer(() => brains[brains.push(new Greeter()) - 1]!, { allowUnverified: true })
  const calls = await Promise.all([call(server.url), call(server.url)])
  await Promise.all(calls.map((driver) => driver.startSession()))
  expect(brains).toHaveLength(2)
  await server.close()
  expect(brains.map((brain) => brain.ended)).toEqual([1, 1])
  await until(() => calls.every((driver) => driver.closeCode !== null))
  expect(calls.map((driver) => driver.closeCode)).toEqual([1001, 1001]) // as Python's server says it
  await expect(call(server.url)).rejects.toThrow('ECONNREFUSED')
})

test('a call that Voqalize ends is closed with 1000', async () => {
  await using server = await brainServer(() => new Greeter(), { allowUnverified: true })
  const driver = await call(server.url)
  await driver.startSession()
  await driver.endSession()
  expect(driver.closeCode).toBe(1000)
})
