/** The three ways to host a brain. */
import { createServer } from 'node:http'
import { WebSocketServer } from 'ws'
import { attach, runSession, serve, SessionRejected, type Channel, type Identity } from '../../src/index.ts'
import { Concierge } from './concierge.ts'

const expectAgent = 'your-agent-id'
const brain = () => new Concierge()

export function onYourOwnSocketServer() {
  new WebSocketServer({ port: 8080 }).on('connection', async (socket, request) => {
    const sessionId = new URL(request.url ?? '', 'ws://localhost').searchParams.get('session_id') ?? ''
    const token = request.headers.authorization
    try {
      await runSession(socket, { brain: (identity) => new Concierge(), sessionId, token, expectAgent })
      socket.close(1000)
    } catch (error) {
      socket.close(error instanceof SessionRejected ? 4000 : 1011)
    }
  })
}

export function onYourHttpServer(signal: AbortSignal) {
  const httpServer = createServer()
  attach(httpServer, { path: '/brain', brain, expectAgent })     // node:http, Express, Fastify, Hono
  attach(httpServer, { path: '/two-agents', brain, expectAgent: ['one', 'two'], signal })
  httpServer.listen(8080)
}

export async function withoutAServer(apiKey: string, version: string, cortexUrl: string, signal: AbortSignal) {
  const factory = ({ agentId }: Identity) => { console.log(agentId); return new Concierge() }
  await serve(factory, { apiKey, version, cortexUrl, signal })
}

export async function withATokenThatExpires(mint: () => string, version: string, cortexUrl: string) {
  await serve(brain, { authorizationProvider: () => `Bearer ${mint()}`, version, cortexUrl })
}

export async function onAnyOtherSocket(channel: Channel) {
  await runSession(channel, { brain, sessionId: 's', allowUnverified: true })
}
