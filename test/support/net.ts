/** Real sockets on localhost, and waiting for what they do without sleeping. */
import { createHash } from 'node:crypto'
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { onTestFinished } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import type { Channel } from '../../src/hosting/channel.ts'
import { WireSerializer } from '../../src/wire/serializer.ts'
import type { Frame } from '../../src/wire/frames.ts'

/** One round of the event loop: what is ready on the sockets happens. */
export const round = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

/** Goes on when `done()` is true. The test's own time limit ends a wait that never does. */
export async function until(done: () => boolean): Promise<void> {
  while (!done()) await round()
}

/** Lets what is on its way over localhost arrive, to show that nothing more comes. */
export async function quiet(rounds = 50): Promise<void> {
  for (let i = 0; i < rounds; i++) await round()
}

/** Whether a promise has settled by now, and how. */
export function watch<T>(promise: Promise<T>): { state: 'pending' | 'resolved' | 'rejected'; error: unknown } {
  const seen: { state: 'pending' | 'resolved' | 'rejected'; error: unknown } = { state: 'pending', error: undefined }
  promise.then(
    () => (seen.state = 'resolved'),
    (error: unknown) => Object.assign(seen, { state: 'rejected', error }),
  )
  return seen
}

/** Moves the clock to its next timer, fires it, and says how long that took. */
export function fireNext(clock: FakeClock): number {
  const before = clock.now()
  const due = clock.nextDue()
  if (due === null) throw new Error('no timer is set')
  clock.moveTo(due)
  clock.fireNext()
  return due - before
}

/** Moves the clock, firing what is due on the way, one round of the event loop after each. */
export async function advance(clock: FakeClock, ms: number): Promise<void> {
  const end = clock.now() + ms
  for (let due = clock.nextDue(); due !== null && due <= end; due = clock.nextDue()) {
    clock.moveTo(due)
    clock.fireNext()
    await round()
  }
  clock.moveTo(end)
  await round()
}

export const clockFor = (): { clock: FakeClock; random: () => number } => ({ clock: new FakeClock(), random: () => 0.5 })

/** A WebSocket server that ends with the test. */
export async function socketServer(
  onConnection: (ws: WebSocket, headers: IncomingHttpHeaders, count: number) => void,
): Promise<{ url: string; server: WebSocketServer; count: () => number }> {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, perMessageDeflate: false })
  await new Promise((resolve) => server.once('listening', resolve))
  let count = 0
  server.on('connection', (ws, request) => {
    ws.on('error', () => {})
    onConnection(ws, request.headers, ++count)
  })
  onTestFinished(async () => {
    const closed = new Promise((resolve) => server.close(resolve))
    for (const ws of server.clients) ws.terminate()
    await closed
  })
  return { url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}`, server, count: () => count }
}

/** A plain HTTP server that ends with the test. */
export async function httpServer(server: Server = createServer()): Promise<{ server: Server; port: number }> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  onTestFinished(() => {
    server.closeAllConnections()
    server.close()
  })
  return { server, port: (server.address() as AddressInfo).port }
}

/** The two ends of a connection in memory. `close` ends it for the other side. */
export class Endpoint implements Channel {
  readonly #inbox: Uint8Array[] = []
  #other!: Endpoint
  #closed = false
  #arrived = Promise.withResolvers<void>()

  static pair(): [Endpoint, Endpoint] {
    const [a, b] = [new Endpoint(), new Endpoint()]
    a.#other = b
    b.#other = a
    return [a, b]
  }

  async send(data: Uint8Array): Promise<void> {
    this.#other.#inbox.push(data)
    this.#other.#arrived.resolve()
  }

  async recv(): Promise<Uint8Array> {
    while (this.#inbox.length === 0) {
      if (this.#closed) throw new Error('channel closed')
      this.#arrived = Promise.withResolvers()
      await this.#arrived.promise
    }
    return this.#inbox.shift()!
  }

  close(): void {
    this.#other.#closed = true
    this.#other.#arrived.resolve()
  }
}

/** Voqalize's side of a session: frames over anything that sends and receives bytes. */
export class VoiceSide {
  readonly #channel: Pick<Channel, 'send' | 'recv'>
  readonly #serializer = new WireSerializer()

  constructor(channel: Pick<Channel, 'send' | 'recv'>) {
    this.#channel = channel
  }

  async send(frame: Frame): Promise<void> {
    await this.#channel.send(this.#serializer.serialize(frame))
  }

  /** Reads until the frames that came since the last call satisfy `done`. */
  async collectUntil(done: (frames: Frame[]) => boolean): Promise<Frame[]> {
    const frames: Frame[] = []
    while (!done(frames)) {
      const frame = this.#serializer.deserializeMessage(await this.#channel.recv())
      if (frame !== null) frames.push(frame)
    }
    return frames
  }

  async textContaining(part: string): Promise<string> {
    const has = (frame: Frame) => frame.frame === 'SpeechChunkFrame' && frame.text.includes(part)
    const found = (await this.collectUntil((frames) => frames.some(has))).find(has)
    return found?.frame === 'SpeechChunkFrame' ? found.text : ''
  }
}

/** A WebSocket server that accepts and then never answers anything: a peer that is gone or stuck. */
export async function silentServer(): Promise<{ url: string; sockets: Duplex[] }> {
  const sockets: Duplex[] = []
  const server = createServer()
  server.on('upgrade', (request, socket) => {
    const accept = createHash('sha1')
      .update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64')
    socket.write(`HTTP/1.1 101 OK\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    socket.on('error', () => {})
    sockets.push(socket)
  })
  const { port } = await httpServer(server)
  onTestFinished(() => sockets.forEach((socket) => socket.destroy()))
  return { url: `ws://127.0.0.1:${port}`, sockets }
}
