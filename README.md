# Voqalize agent SDK for Node.js

Write the brain of a [Voqalize](https://docs.voqalize.com) voice agent in TypeScript or JavaScript.

Voqalize puts an agent into your app that people talk to. It runs the microphone, the speech recognition, the voice and the avatar.
You write the **brain**: a small server program that gets what the caller said as text, and streams back what to say and what
to do on the screen.

```ts
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type Session, type UserMessage } from '@voqalize/agent-sdk'

export class Echo extends Brain {
  override greet() {
    return 'Hi! Say something and I will repeat it.'
  }

  override async *onUserMessage(_session: Session, msg: UserMessage) {
    yield new SpeechStart()
    yield new SpeechChunk(`You said: ${msg.text}`)
    yield new SpeechEnd()
  }
}
```

```sh
npm install @voqalize/agent-sdk@next
```

**Until 0.1.0 is out there are only test versions**, and `@next` is needed to get them: without it npm installs an empty placeholder.

It needs Node.js 26.15.1 or later, and is an ES module that `require()` can load too. It behaves as
[`voqalize-agent-sdk`](https://pypi.org/project/voqalize-agent-sdk/) 0.19.0 for Python does, and has version numbers of its own. Until 1.0 a
release may change the interface, so pin the version.

## Guides

| | |
|---|---|
| [Quickstart](doc/guide/quickstart.md) | Hear a brain that you wrote, from your own computer |
| [The brain](doc/guide/brain.md) | Callbacks, speech, interruptions, actions on the screen, events from the app |
| [Models and tools](doc/guide/models-and-tools.md) | `GeminiBrain`, `OpenAIBrain`, a model of your own, and what a tool may return |
| [Stage](doc/guide/stage.md) | Move the page while the voice reaches the words |
| [Hosting](doc/guide/hosting.md) | On your own server, or without one, and what to watch in production |
| [Testing](doc/guide/testing.md) | The conformance kit, and tests of your own |
| [Coming from Python](doc/guide/from-python.md) | The names, and what is different |

How a voice agent should behave, and everything outside the brain, is on [docs.voqalize.com](https://docs.voqalize.com). Its examples are in Python;
[Coming from Python](doc/guide/from-python.md) translates them.

## What is in the package

| Import | What |
|---|---|
| `@voqalize/agent-sdk` | `Brain`, sessions, speech, actions, app events, hosting |
| `@voqalize/agent-sdk/gemini`, `/openai` | The ready-made brains. Each needs its model's package: `@google/genai` or `openai` |
| `@voqalize/agent-sdk/voice` | `VoiceCore`, to connect a model of your own, and `tool` |
| `@voqalize/agent-sdk/stage` | Stage's half in the brain |
| `@voqalize/agent-sdk/conformance` | The test kit |
| `@voqalize/agent-sdk/wire` | The messages between Voqalize and a brain. Most brains never need it |

`npx voqalize --help` lists the commands: types for your app, Stage specs, and the conformance kit.

## The repository

[AGENTS.md](AGENTS.md) explains the repository, [doc/progress.md](doc/progress.md) says how far the build is and what was not
verified, and [doc/releasing.md](doc/releasing.md) how a release is made.

Apache-2.0.
