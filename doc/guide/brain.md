# The brain

Extend `Brain`. One new brain is made for each call, so what it keeps in its fields belongs to that call. Only `onUserMessage` is
required.

| Callback | When |
|---|---|
| `onSessionStart(session)` | The call begins, before the greeting. Set the voice and language here |
| `greet(session)` | Returns the first line, or nothing. No model call: the caller is already on the line |
| `onUserMessage(session, msg, turn)` | The caller said something: `msg.text`, and `msg.language` |
| `onUserIdle(session, idle, turn)` | The caller has gone quiet. It may speak, or end the call |
| `onRtvi(session, msg)` | Your app sent an event |
| `onFinalize(session, fin)` | What the caller heard of one piece of speech |
| `onError(session, error)` | Voqalize reports a problem |
| `onSessionEnd(session)` | The call is over. Save what you need |

An error in a callback is logged. It ends the turn at most, and never another call.

## Speaking

Yield a `SpeechStart`, then the text as it comes, then a `SpeechEnd`. Send each piece at once: the voice starts with the first
words and does not wait for the end.

```ts
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type Session, type Turn, type UserMessage } from '@voqalize/agent-sdk'

/** Any source of text: your model, your search, a template. */
declare function answer(question: string, options: { signal: AbortSignal }): AsyncIterable<string>

export class Concierge extends Brain {
  override async *onUserMessage(_session: Session, msg: UserMessage, { signal }: Turn) {
    yield new SpeechStart()
    for await (const text of answer(msg.text, { signal })) yield new SpeechChunk(text)
    yield new SpeechEnd()
  }
}
```

One turn may have several such pieces. A callback that does not speak can be a plain function.

## Interruptions

People talk over an agent. Then Voqalize goes quiet at once, and nothing more of that turn is sent. But **JavaScript cannot stop
code that waits**, so your code has to help:

- Give `turn.signal` to everything that takes one: your model, `fetch`, your database. It aborts at the interruption.
- For work that takes no signal use `await turn.race(promise)`. It rejects at the interruption, and the work goes on
  without you.
- Call `signal.throwIfAborted()` before you change something after a wait. An action that an interrupted turn dispatches still
  reaches the screen.

The old turn may still be cleaning up when the next one begins. So keep nothing in "the current turn" of your brain.

`fin.heard` in `onFinalize` is what the caller really heard, and `fin.interrupted` says whether that was less than you sent.
Write that into your history, not what you sent: the caller asks about what they heard. The
[ready-made brains](models-and-tools.md) do it for you.

## The screen

An action is a name and a schema. Your app gets exactly these fields, and one that you left out is `null`:

```ts
// actions.ts
import { defineAction, defineEvent } from '@voqalize/agent-sdk'
import { z } from 'zod'

const Room = z.object({ id: z.string(), euros: z.number().nullable() })
export const ShowRooms = defineAction('show_rooms', z.object({ rooms: z.array(Room) }))
export const RoomOpened = defineEvent('room_opened', z.object({ id: z.string() }))
```

```ts
// desk.ts
import { AppEvents, Brain, type RTVIMessage, type Session, type UserMessage } from '@voqalize/agent-sdk'
import { RoomOpened, ShowRooms } from './actions.ts'

const EVENTS = new AppEvents(RoomOpened)

export class Desk extends Brain {
  looking: string | null = null

  override onUserMessage(session: Session, _msg: UserMessage) {
    session.dispatch(ShowRooms({ rooms: [{ id: '204', euros: 120 }] }))
  }

  override onRtvi(_session: Session, msg: RTVIMessage) {
    const event = EVENTS.parse(msg) // typed by its name, or null. It never throws
    if (event?.event === 'room_opened') this.looking = event.payload.id
  }
}
```

`npx voqalize types actions.ts -o voqalize.gen.ts` writes the types of both for your app. The schemas are followed strictly: a
page that sends `"5"` for a number is refused, unless your schema says `z.coerce.number()`. Any library with
[Standard Schema](https://standardschema.dev) and Standard JSON Schema should do. We tested zod 4.

Two things about events: send long ids as text, because JavaScript rounds whole numbers above 2^53. And an event that the app
sends at the very moment of hanging up may not arrive.

To move the page exactly when the voice says the words, use [Stage](stage.md).

## The call

```ts
import { Brain, type Session, type UserIdle, type UserMessage } from '@voqalize/agent-sdk'

export abstract class Settled extends Brain {
  override async onSessionStart(session: Session) {
    const { customer_id: customer } = session.init // what your app passed when it started the call
    console.log(session.id, session.agentId, customer)
    if (session.canConfigureStrings) {
      // A language goes on both sides: what is heard, and what is spoken.
      await session.configure({ tts: { language: 'hi' }, stt: { languages: ['hi'] }, idle: { timeoutMs: 20_000 } })
    }
  }

  override onUserIdle(session: Session, idle: UserIdle) {
    if (idle.level >= 2) session.end('nobody there')
  }

  override onUserMessage(session: Session, _msg: UserMessage) {
    // For work beside the call. An error in it is logged; a bare promise that fails would end the process.
    session.background(fetch('https://example.com/log', { method: 'POST' }))
  }
}
```

`configure` and `cancelSpeech` wait for Voqalize's answer, and reject when it refuses. A voice, a language or a wait for the caller
is checked at once: a mistake is a `ConfigError`.

## Logs

The SDK writes to standard error, from `INFO` up. `configureLogging({ level: 'WARNING' })` changes the level, and
`configureLogging({ jsonLogs: true })` writes one JSON object for each line, with the ids of the call. **What people say, the arguments of tools and the values of events are logged at `DEBUG` only.** Do not run
production at `DEBUG`.
