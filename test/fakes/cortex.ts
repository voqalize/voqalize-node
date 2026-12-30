/**
 * A relay that stands in for Cortex, on localhost. A port of Python's `fakes/cortex.py`.
 *
 * - The voice side connects to `pygatoUrl(sessionId, agentId)`: one session on each connection, a
 *   message is `[payload]`.
 * - The agent connects to `agentUrl(agentId)`: every session on one connection, a message is
 *   `[16 bytes that name the session][payload]`. The relay adds and removes the 16 bytes.
 *
 * It checks no token. It takes `agent_id` from the bearer token, or from the query. What the voice
 * side sends before the agent has ever connected waits; later it is dropped, as Cortex does.
 */
import { createHash } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocket, WebSocketServer } from 'ws'

const SESSION_ID_LENGTH = 16
const NAMESPACE = Buffer.from('d1e83b8d3a3b4ab59c0c9c8d6f5d8a01', 'hex')

/** The 16 bytes of a test's session id: a version 5 UUID of its text, also when it is a UUID. */
export function relayIdBytes(sessionId: string): Buffer {
  const bytes = createHash('sha1').update(NAMESPACE).update(sessionId).digest().subarray(0, SESSION_ID_LENGTH)
  bytes[6] = (bytes[6]! & 0x0f) | 0x50
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  return bytes
}

interface AgentLeg {
  ws: WebSocket | null
  everConnected: boolean
  /** What came for this agent before it first connected. */
  buffered: Buffer[]
}

interface Session {
  readonly id: string
  readonly agentId: string
  pygato: WebSocket | null
  toDrop: { pygatoToAgent: number; agentToPygato: number }
}

export class FakeCortex implements AsyncDisposable {
  readonly #server: WebSocketServer
  readonly #agents = new Map<string, AgentLeg>()
  readonly #sessions = new Map<string, Session>()
  /** The headers of every connection an agent has made. */
  readonly agentRequests: IncomingMessage['headers'][] = []

  private constructor(server: WebSocketServer) {
    this.#server = server
    server.on('connection', (ws, request) => this.#accept(ws, request))
  }

  static async start(): Promise<FakeCortex> {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0, perMessageDeflate: false })
    await new Promise((resolve) => server.once('listening', resolve))
    return new FakeCortex(server)
  }

  baseUrl(): string {
    return `ws://127.0.0.1:${(this.#server.address() as AddressInfo).port}`
  }

  pygatoUrl(sessionId: string, agentId: string): string {
    return `${this.baseUrl()}?session_id=${sessionId}&agent_id=${agentId}`
  }

  agentUrl(agentId: string): string {
    return `${this.baseUrl()}/agent?agent_id=${agentId}`
  }

  async close(): Promise<void> {
    const closed = new Promise((resolve) => this.#server.close(resolve))
    for (const ws of this.#server.clients) ws.terminate()
    await closed
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.close()
  }

  // ─── Failures ─────────────────────────────────────────────────────────────

  /** Resolves when the socket has closed. */
  async killPygatoLeg(sessionId: string, code = 4001): Promise<void> {
    const session = this.#sessions.get(sessionId)
    const ws = session?.pygato
    if (!session || !ws) return
    session.pygato = null
    await closing(ws, code)
  }

  /** Resolves when the socket has closed. */
  async killAgentLeg(agentId: string, code = 4001): Promise<void> {
    const agent = this.#agents.get(agentId)
    const ws = agent?.ws
    if (!agent || !ws) return
    agent.ws = null
    await closing(ws, code)
  }

  /** Loses the next `n` messages of a session, one way. */
  dropNext(sessionId: string, options: { n?: number; direction?: keyof Session['toDrop'] } = {}): void {
    const session = this.#sessions.get(sessionId)
    if (!session) throw new Error(`FakeCortex: no session ${sessionId}`)
    session.toDrop[options.direction ?? 'pygatoToAgent'] += options.n ?? 1
  }

  /** Whether the agent is connected now. */
  agentConnected(agentId: string): boolean {
    return this.#agents.get(agentId)?.ws != null
  }

  // ─── Connections ──────────────────────────────────────────────────────────

  #accept(ws: WebSocket, request: IncomingMessage): void {
    ws.on('error', () => {})
    const { pathname, searchParams } = new URL(request.url ?? '/', 'ws://localhost')
    const agentId = agentIdOf(request.headers.authorization) ?? searchParams.get('agent_id')
    if (pathname === '/agent') {
      this.agentRequests.push(request.headers)
      if (agentId) this.#serveAgent(ws, agentId)
      else ws.close(1003, 'missing agent_id')
      return
    }
    const sessionId = searchParams.get('session_id')
    if (sessionId && agentId) this.#servePygato(ws, sessionId, agentId)
    else ws.close(1003, 'missing session_id/agent_id')
  }

  #servePygato(ws: WebSocket, sessionId: string, agentId: string): void {
    let session = this.#sessions.get(sessionId)
    if (!session) {
      session = { id: sessionId, agentId, pygato: null, toDrop: { pygatoToAgent: 0, agentToPygato: 0 } }
      this.#sessions.set(sessionId, session)
    }
    const mine = session
    mine.pygato = ws
    ws.on('message', (data, isBinary) => {
      if (isBinary) this.#toAgent(mine, data as Buffer)
    })
    ws.on('close', () => {
      if (mine.pygato === ws) mine.pygato = null
    })
  }

  #serveAgent(ws: WebSocket, agentId: string): void {
    const agent = this.#agentLeg(agentId)
    // One connection for each agent: a new one takes the place of the old.
    agent.ws = ws
    agent.everConnected = true
    for (const message of agent.buffered.splice(0)) ws.send(message)
    ws.on('message', (data, isBinary) => {
      if (isBinary) this.#toPygato(data as Buffer)
    })
    ws.on('close', () => {
      if (agent.ws === ws) agent.ws = null
    })
  }

  #agentLeg(agentId: string): AgentLeg {
    let agent = this.#agents.get(agentId)
    if (!agent) this.#agents.set(agentId, (agent = { ws: null, everConnected: false, buffered: [] }))
    return agent
  }

  // ─── Messages ─────────────────────────────────────────────────────────────

  #toAgent(session: Session, payload: Buffer): void {
    if (session.toDrop.pygatoToAgent > 0) {
      session.toDrop.pygatoToAgent--
      return
    }
    const message = Buffer.concat([relayIdBytes(session.id), payload])
    const agent = this.#agentLeg(session.agentId)
    if (agent.ws) agent.ws.send(message, () => {})
    else if (!agent.everConnected) agent.buffered.push(message)
  }

  #toPygato(message: Buffer): void {
    const id = message.subarray(0, SESSION_ID_LENGTH)
    const session = [...this.#sessions.values()].find((s) => relayIdBytes(s.id).equals(id))
    if (!session) return
    if (session.toDrop.agentToPygato > 0) {
      session.toDrop.agentToPygato--
      return
    }
    session.pygato?.send(message.subarray(SESSION_ID_LENGTH), () => {})
  }
}

function closing(ws: WebSocket, code: number): Promise<void> {
  return new Promise((resolve) => {
    if (ws.readyState === WebSocket.CLOSED) return resolve()
    ws.once('close', () => resolve())
    ws.close(code)
  })
}

/** A key (`sk_…`) is the agent's id; of a token it is the claim, which nobody checks here. */
function agentIdOf(authorization: string | undefined): string | null {
  const token = /^bearer (.*)$/i.exec(authorization ?? '')?.[1]?.trim()
  if (!token) return null
  if (token.startsWith('sk_')) return token
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as { agent_id?: string }
    return claims.agent_id || null
  } catch {
    return null
  }
}
