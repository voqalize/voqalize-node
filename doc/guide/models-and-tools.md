# Models and tools

`GeminiBrain` and `OpenAIBrain` do what every brain with a model has to do: they speak while the model writes, run its tools, stop
the request when the caller talks over it, and keep the conversation as the caller **heard** it. You bring the instructions,
a greeting and the tools.

## A brain on Gemini

```sh
npm install @google/genai zod
```

```ts
// concierge.ts
import { GoogleGenAI } from '@google/genai'
import { defineAction, type Session } from '@voqalize/agent-sdk'
import { GeminiBrain, tool } from '@voqalize/agent-sdk/gemini'
import { z } from 'zod'

const Booking = z.object({ destination: z.string().describe('The city, as the caller said it.') })
const OpenBooking = defineAction('open_booking', Booking)

// One for the process: it reuses its connections. Name the version, as Python's package does.
const client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY ?? '', apiVersion: 'v1beta' })

export class Concierge extends GeminiBrain {
  constructor() {
    super({ client, systemInstruction: 'You are a travel desk. Answer in one or two short sentences, without markdown.' })
  }

  override greet() {
    return 'Travel desk, where to?'
  }

  // What you only know once the call has begun.
  override onSessionStart(session: Session) {
    this.systemInstruction += ` The caller's name is ${String(session.init.name ?? 'not known')}.`
  }

  override get tools() {
    return [this.openBooking, this.findFares]
  }

  openBooking = tool({
    name: 'open_booking', description: 'Put the booking form on screen.', input: Booking,
    run: ({ destination }) => {
      this.session.dispatch(OpenBooking({ destination }))
      return 'The form is on screen.'
    },
  })

  findFares = tool({
    name: 'find_fares', description: 'Today\'s cheapest fares to a city.', input: Booking, needsResultNow: true,
    run: async ({ destination }, { signal }) => {
      const answer = await fetch(`https://example.com/fares?to=${encodeURIComponent(destination)}`, { signal })
      return answer.json()
    },
  })
}
```

Without `model` it uses `gemini-3.5-flash` with the least thinking, which is quick enough to talk to. On another model, measure first.

## A brain on OpenAI

The same, with the package `openai`, and `model` must be named:

```ts
import { OpenAIBrain } from '@voqalize/agent-sdk/openai'
import OpenAI from 'openai'

const client = new OpenAI()

export class Coach extends OpenAIBrain {
  constructor() {
    super({ client, model: 'gpt-6.1-terra', reasoning: 'medium', systemInstruction: 'You are a coach. Answer in one or two short sentences.' })
  }
}
```

**`OpenAIBrain` is held to Python's by scripted tests. It was not tried with the real OpenAI service yet.**

## Tools

**The model speaks, then calls, and the result waits.** By default the model reads a result with the caller's next sentence. That is
right for whatever changes the screen: tell the model to say one short line and call in the same answer. With `needsResultNow: true` the
model is asked again at once, because it needs the result for this answer: a price, a balance, what is in the cart. The caller waits for
that, so return within 20 ms where you can. A slower tool is logged.

- **Slow work** goes on beside the call: `session.background(promise)`, and return at once.
- **Wrong arguments** never reach `run`. The model reads what was wrong, and can correct itself.
- **An error that you throw** is read by the model, with your text. Write what it should do next, and no secret.
- **`turn.signal`** aborts when the caller talks over the turn.
- **`this.session`** is the call, everywhere in the brain.

### What a tool may return

Return only what the model needs: it reads the whole result again in every later request. Anything that JSON has is told as it is. A `Map`
becomes an object, a `Set` a list, a `Date` its text, bytes their text, `undefined` null. Of one result is left out

- each list and object that comes after 1,000,000 values;
- each list and object below 254 levels;
- each text that does not fit into 16,000,000 characters.

The model then reads that something was left out, and the log has a warning with the name of the tool. A result must be finite: an iterator
without an end blocks the process.

## Change what a turn does

`respond` answers the conversation as it is. Override it to add to every turn:

```ts
import { ToolChoice, type OpenAIBrain } from '@voqalize/agent-sdk/openai'
import type { Session, Speech } from '@voqalize/agent-sdk'

/** Says something when the model only called tools. */
export async function* neverSilent(brain: OpenAIBrain, session: Session, answer: AsyncIterable<Speech>) {
  let spoke = false
  for await (const speech of answer) {
    spoke ||= speech.type === 'speechStart'
    yield speech
  }
  if (!spoke) yield* brain.respondWith(session, { tools: ToolChoice.NONE })
}
```

- `this.sayLine('One moment.')` speaks a line of yours inside a turn: `yield* this.sayLine(…)`. With `{ remember: true }` the model
  learns of it.
- `this.appendNote('(They set the quantity to 3.)')` tells the model something without starting a turn, such as what the caller did
  on the screen.

You may hold speech back, drop it, or rewrite it in `respond`. The brain works out what of an answer was really heard, by the text. If you
block one answer and speak the next in wholly different words, it cannot tell them apart before Voqalize reports what was heard.

## A model of your own

Extend `VoiceCore` from `@voqalize/agent-sdk/voice`. It has everything above; you write about fifteen small methods that translate between
your model's messages and the core. [`own-model.ts`](../../test/examples/own-model.ts) is a complete one.
