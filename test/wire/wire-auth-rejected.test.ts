/** A key that Cortex refuses fails at once, once, and says why. Ports `wire/test_wire_auth_rejected.py`. */
import { createServer } from 'node:http'
import { expect, onTestFinished, test } from 'vitest'
import { serve } from '../../src/index.ts'
import { AuthRejected, MultiplexedWire, PermanentClose, WireClosed } from '../../src/wire/index.ts'
import { captureLogs } from '../support/session.ts'
import { clockFor, fireNext, httpServer, quiet, until, watch } from '../support/net.ts'

/** Answers every upgrade with `status`. */
async function refusingServer(status: number): Promise<{ url: string; asked: () => number }> {
  let asked = 0
  const server = createServer()
  server.on('upgrade', (_request, socket) => {
    asked++
    socket.on('error', () => {})
    socket.end(`HTTP/1.1 ${status} No\r\nContent-Length: 3\r\nConnection: close\r\n\r\nno\n`)
  })
  const { port } = await httpServer(server)
  return { url: `ws://127.0.0.1:${port}/agent`, asked: () => asked }
}

function logs() {
  const { lines, stop } = captureLogs()
  onTestFinished(stop)
  return lines
}

test.each([401, 403])('start rejects on HTTP %i and does not try again', async (status) => {
  logs()
  const { url, asked } = await refusingServer(status)
  const internals = clockFor()
  const wire = MultiplexedWire.withInternals({ url, headers: { Authorization: 'Bearer sk_wrong' } }, null, internals)
  const error = await wire.start().then(() => null, (e: unknown) => e)

  expect(error).toBeInstanceOf(AuthRejected)
  expect(error).toBeInstanceOf(PermanentClose)
  expect(error).toMatchObject({ status, code: status, name: 'AuthRejected' })
  // The message names what the reader can do something about.
  expect(String(error)).toContain(String(status))
  expect(String(error)).toContain('sk_')
  await expect(wire.recv()).rejects.toBe(error)
  await expect(wire.send(new Uint8Array(16), new Uint8Array(1))).rejects.toBe(error)
  expect(asked()).toBe(1)
  expect(internals.clock.nextDue()).toBeNull()
})

test('serve rejects with it', async () => {
  logs()
  const { url } = await refusingServer(401)
  const brain = () => { throw new Error('no call can come') }
  await expect(serve(brain, { apiKey: 'sk_revoked', version: '1.0.0', cortexUrl: url })).rejects.toThrow(AuthRejected)
})

test('a server that is only down is tried again', async () => {
  const lines = logs()
  const internals = clockFor()
  // Nothing listens on port 1.
  const wire = MultiplexedWire.withInternals({ url: 'ws://127.0.0.1:1/agent' }, null, internals)
  const start = watch(wire.start())
  for (let i = 0; i < 3; i++) {
    await until(() => lines.length > i)
    await quiet(3)
    fireNext(internals.clock)
  }
  expect(start.state).toBe('pending')
  await wire.close()
  await until(() => start.state !== 'pending')
  expect(start.error).toBeInstanceOf(WireClosed)
  expect(internals.clock.nextDue()).toBeNull()
})

test.each([500, 404, 429])('HTTP %i is tried again', async (status) => {
  const lines = logs()
  const { url, asked } = await refusingServer(status)
  const internals = clockFor()
  const wire = MultiplexedWire.withInternals({ url }, null, internals)
  const start = watch(wire.start())
  await until(() => lines.length > 0)
  await quiet(3)
  expect(lines[0]?.message).toBe(`wire: connect attempt 1 failed (the server answered with HTTP ${status}); retrying in 0.10s`)
  fireNext(internals.clock)
  await until(() => asked() === 2)
  expect(start.state).toBe('pending')
  await wire.close()
})
