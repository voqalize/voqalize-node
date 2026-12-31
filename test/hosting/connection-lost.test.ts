import { afterEach, beforeEach, expect, onTestFinished, test } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import type { AddressInfo } from 'node:net'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import { Brain, type Session } from '../../src/index.ts'
import { serveWith } from '../../src/hosting/serve.ts'
import { EndFrame, RTVIFrame, SessionStartFrame } from '../../src/wire/frames.ts'
import { RTVIType } from '../../src/wire/vocabulary.ts'
import { WireSerializer } from '../../src/wire/serializer.ts'
import { quiet, until } from '../support/net.ts'
import { captureLogs, EVERYTHING } from '../support/session.ts'
import { openCall, rest, startFrame } from '../support/adapter.ts'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => void (logs = captureLogs()))
afterEach(() => logs.stop())

/** `serve` with one call, on a relay that can go away. */
async function served(brain: Brain) {
  const relay = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await new Promise((r) => relay.once('listening', r))
  const connected = new Promise<WebSocket>((r) => relay.once('connection', r))
  const stop = new AbortController(), clock = new FakeClock()
  const over = serveWith(() => brain, { version: '1', cortexUrl: `ws://127.0.0.1:${(relay.address() as AddressInfo).port}`, apiKey: 'k', signal: stop.signal }, { clock, random: () => 0.5 })
  const socket = await connected
  const send = (frame: Parameters<WireSerializer['serialize']>[0]) => socket.send(Buffer.concat([Buffer.alloc(16, 1), new WireSerializer().serialize(frame)]))
  onTestFinished(async () => { stop.abort(); await over; relay.close() })
  send(new SessionStartFrame({ sessionId: 's', turnId: 1n, capabilities: new Set(EVERYTHING) }))
  return { send, clock, drop: () => { relay.close(); socket.terminate() } }
}
class Asks extends Brain {
  held: Session | null = null
  seen = ''
  hold: Promise<void> | null = null
  override async *onUserMessage() {}
  override onSessionStart(session: Session) { this.held = session }
  ask() { return this.held!.configure({}).catch((e: Error) => void (this.seen = e.name)) }
  override onSessionEnd() { return this.hold ?? this.ask() as Promise<void> }
}

test('serve: a request that waits in onSessionEnd fails when the connection drops', async () => {
  const brain = new Asks()
  const { send, drop, clock } = await served(brain)
  send(new EndFrame())
  await until(() => brain.held !== null && clock.nextDue() !== null)
  await quiet()
  drop()
  await quiet(500)
  await quiet()
  expect(brain.seen).toBe('AbortError') // the clock stands still
})

test('serve: a request that begins after the connection dropped fails at once', async () => {
  const brain = new Asks()
  const { drop } = await served(brain)
  await until(() => brain.held !== null)
  drop()
  await quiet(200)
  void brain.ask()
  await quiet()
  expect(brain.seen).toBe('AbortError')
})

test('serve: the warning of an app message that comes while the call closes names the call', async () => {
  const brain = new Asks(), gate = Promise.withResolvers<void>()
  brain.hold = gate.promise
  const { send } = await served(brain)
  send(new EndFrame())
  await quiet()
  send(new RTVIFrame({ type: RTVIType.CLIENT_MESSAGE, data: 1 }))
  await until(() => logs.lines.some((l) => l.message.includes('was dropped')))
  gate.resolve()
  expect(logs.lines.find((l) => l.message.includes('was dropped'))!.call?.sessionId).toBe('01010101-0101-0101-0101-010101010101')
})

test('a request made before a second good start fails too when the connection goes', async () => {
  let seen = ''
  const brain = new Asks()
  brain.hold = Promise.resolve()
  const { runner, receive } = openCall(brain)
  await receive(startFrame())
  void brain.held!.configure({}).catch((e: Error) => void (seen = e.name))
  await receive(startFrame())
  runner.disconnected()
  void runner.cancel()
  await rest()
  expect(seen).toBe('AbortError')
})
