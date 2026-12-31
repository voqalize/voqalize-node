# Hosting

| | When |
|---|---|
| `attach` | You have an HTTP server. Voqalize connects to it, once for each call. **Use this in production** |
| `serve` | Voqalize cannot reach you: a laptop, or a network that only lets connections out. One connection for all calls |
| `runSession` | You accept the WebSocket yourself |

## On your server

```ts
// server.ts
import { createServer } from 'node:http'
import { attach, configureLogging } from '@voqalize/agent-sdk'
import { Concierge } from './concierge.ts'

const expectAgent = process.env.VOQALIZE_AGENT_ID
if (!expectAgent) throw new Error('set VOQALIZE_AGENT_ID to the agent that this server is for')

configureLogging({ jsonLogs: true })
const stop = new AbortController()
const server = createServer((_request, response) => response.end('ok'))
attach(server, { path: '/brain', brain: () => new Concierge(), expectAgent, signal: stop.signal })
server.listen(8080)

process.once('SIGTERM', () => {
  stop.abort() // no new call; those that run end after their onSessionEnd
  server.close()
})
```

```ts
// concierge.ts
import { Brain, type Session } from '@voqalize/agent-sdk'

export class Concierge extends Brain {
  override onUserMessage(session: Session) {
    session.end()
  }
}
```

Put it behind TLS, and set the agent's `brain_url` to `wss://your-host/brain`. For Express, Fastify and Hono give `attach` the `node:http`
server below them, such as the one that `app.listen()` returns. We tested `node:http` only.

- **Every call is checked.** Voqalize signs a token for each call, and `attach` checks it. `expectAgent` is required: Voqalize signs a valid
  token for every agent that it calls, so without it anybody could point an agent of theirs at your URL. One server can host several agents:
  pass a list, and read `agentId` in the factory, `brain: ({ agentId }) => …`.
- **`allowUnverified: true`** skips the check. For your own computer only.
- **The proxy in front of it** must let a WebSocket stay open for as long as a call lasts, at least an hour.

## Without a server

```ts
import { Brain, serve, type Session } from '@voqalize/agent-sdk'

class Concierge extends Brain {
  override onUserMessage(session: Session) {
    session.end()
  }
}

const stop = new AbortController()
process.once('SIGINT', () => stop.abort())
await serve(() => new Concierge(), {
  version: '0.1.0',
  cortexUrl: process.env.VOQALIZE_CORTEX_URL ?? '',
  apiKey: process.env.VOQALIZE_AGENT_SECRET ?? '',
  signal: stop.signal,
})
```

It connects again by itself when the connection drops, but the calls on it end. It gives up when the key is refused.

## What to watch in production

- **One process runs many calls on one thread.** Code that computes for long, or a loop without a wait, stops all of them. In our load test 100
  calls in one process were silent within 5 ms after an interruption. Measure your own brain.
- **A promise that fails with nobody waiting for it ends the process, and every call in it.** That is how Node works. The SDK takes care of all
  that it calls, and of `session.background(promise)`. For your own code, a lint rule such as `no-floating-promises` helps.
- **A deployment ends the calls that run.** Give them time after `SIGTERM`. Or turn on redial with `session.configure({ redial: { enabled: true } })`,
  keep the state of the call in a store, and let the process end without closing: Voqalize then connects again.
  [How that works](https://docs.voqalize.com/build/hosting/#surviving-a-redeploy).
- **Logs** hold no words of a call from `INFO` up. `DEBUG` does.
