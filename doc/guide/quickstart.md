# Quickstart

You write a brain in one file, run it on your own computer, and talk to it in the browser. There is no page to build and no
tunnel to set up: the brain dials out to Voqalize.

You need Node.js 26.15.1 or later, and an account on [app.voqalize.com](https://app.voqalize.com).

## 1. Install

```sh
mkdir concierge && cd concierge
npm init -y && npm pkg set type=module
npm install @voqalize/agent-sdk
```

## 2. Write the brain

Save this as `brain.ts`. Node runs it as it is:

```ts
// brain.ts
import { Brain, configureLogging, serve, SpeechChunk, SpeechEnd, SpeechStart, type Session, type UserMessage } from '@voqalize/agent-sdk'

class Concierge extends Brain {
  override greet() {
    return "Hi, I'm your first Voqalize agent. Say something and I'll repeat it."
  }

  override async *onUserMessage(_session: Session, msg: UserMessage) {
    yield new SpeechStart()
    yield new SpeechChunk(`You said: ${msg.text}`)
    yield new SpeechEnd()
  }
}

const { VOQALIZE_CORTEX_URL: cortexUrl, VOQALIZE_AGENT_SECRET: apiKey } = process.env
if (!cortexUrl || !apiKey) throw new Error('set VOQALIZE_CORTEX_URL and VOQALIZE_AGENT_SECRET')

configureLogging()
await serve(() => new Concierge(), { version: '0.1.0', cortexUrl, apiKey })
```

- `greet` returns the first line of every call.
- `onUserMessage` gets each thing that the caller said, and yields one piece of speech: a start, the text, an end.
- `serve` connects to Voqalize and runs every call over that one connection. It makes a new brain for each call.
  `version` is a label of yours, which tells you later which build answered.

## 3. Create the agent

In the console, create an agent, set it to dial out through Cortex, and create its secret key. The console shows both values. A
coding agent can do the same through [Voqalize's MCP server](https://docs.voqalize.com/reference/mcp/): `create_agent`, then
`create_agent_credentials`.

## 4. Run it

```sh
export VOQALIZE_AGENT_SECRET=sk_...
export VOQALIZE_CORTEX_URL=wss://...
node brain.ts
```

It logs `wire: connected`. Leave it running.

## 5. Talk to it

Open the agent's **Playground** in the console, start a session, allow the microphone and say something. You hear the
greeting, and then your own words. If the session does not start, look whether `brain.ts` still runs and whether both values are
exactly those of the console.

## Next

Give it a model: [Models and tools](models-and-tools.md). Then put it on your own server: [Hosting](hosting.md).
