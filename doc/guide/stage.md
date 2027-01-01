# Stage

With Stage the agent moves the page **while its voice reaches the words**: it scrolls to a heading as it names it, and presses a filter as
it says so. The model writes cues into its answer, such as `{show: Our sheets}`. The brain takes them out of the speech, and the page
carries them out. What the page then did, or refused, comes back, so the agent knows what is on the screen.

The page's half is [`@voqalize/stage`](https://www.npmjs.com/package/@voqalize/stage). Both read one file, the Stage Spec.

## The spec

```json
{
  "stage": 1,
  "id": "shop",
  "languages": ["en"],
  "kits": [{ "id": "commerce", "major": 1, "moves": ["commerce.filter", "commerce.compare"] }],
  "moves": [
    {
      "id": "core.show",
      "verb": "show",
      "class": "look",
      "args": [{ "name": "target", "doc": "A part of the page, by the heading the visitor sees." }],
      "say": "{show: Heading} scrolls to that part of the page and rings it.",
      "doc": "Scroll to a part of the page and ring it."
    }
  ]
}
```

```sh
npx voqalize stage check scene.json
npx voqalize stage gen scene.json --ts scene.gen.ts --json scene.page.json   # for the page
```

`npx voqalize stage schema` prints the JSON Schema of this file, for your editor.

## The brain

```ts
// shop.ts
import { fileURLToPath } from 'node:url'
import { GoogleGenAI } from '@google/genai'
import type { RTVIMessage, Session } from '@voqalize/agent-sdk'
import { GeminiBrain } from '@voqalize/agent-sdk/gemini'
import { loadSpec, Mirror, renderPrompt, Stage, StagePageEvents } from '@voqalize/agent-sdk/stage'

const SPEC = loadSpec(fileURLToPath(new URL('./scene.json', import.meta.url)))
const PROMPT = `You are the guide on a shop's website. You can move the visitor's screen.
The page has the parts "Our sheets" and "Filters". The filters are Size (Queen, King) and Colour (White, Sand).
Put a cue at the start of the sentence that it belongs to; the page moves as you say it:
${renderPrompt(SPEC)}`

const client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY ?? '', apiVersion: 'v1beta' })

export class ShopBrain extends GeminiBrain {
  stage = new Stage({
    dispatch: (action) => this.session.dispatch(action),
    moves: SPEC.moveSet(),
    mirror: new Mirror(SPEC),
  })

  constructor() {
    super({ client, systemInstruction: PROMPT })
  }

  /** Takes the cues out of the answer and sends them to the page. */
  override respond(session: Session) {
    return this.stage.cued(super.respond(session))
  }

  /** What the page did, and what changed on it. */
  override onRtvi(_session: Session, msg: RTVIMessage) {
    const event = StagePageEvents.parse(msg)
    if (event === null) return
    const got = this.stage.handle(event)
    if (got?.type === 'folded' && got.note !== null) this.appendNote(got.note)
    if (got?.type === 'stageResult' && got.outcome !== 'applied' && got.outcome !== 'partial') {
      this.appendNote(`[${got.move} did not happen: ${got.detail ?? got.outcome}]`)
    }
  }

  /** Reports a move that the page never answered. */
  override onSessionStart(session: Session) {
    session.background(this.stage.watch((result) => this.appendNote(`[No answer about ${result.move}.]`)))
  }
}
```

**Give the model the exact words of the page**, as the prompt here does with the filters. A page refuses "Color" when its filter is called
"Colour", and the agent has then promised something that did not happen.

A move that needs the visitor's yes is not a cue. Send it from a tool with `this.stage.send('commerce.cart_add', { … })`, after they
agreed.

The design of a good scene is on [docs.voqalize.com](https://docs.voqalize.com/build/stage/).
