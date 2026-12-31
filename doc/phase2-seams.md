# Phase 2 seams: Stage and the ready-made brains

What the phase 2 builders agree on. `doc/phase1-seams.md` still holds: its rules for builders, "What null, undefined and empty
mean", and the list of Python tests by file, with a table for phase 2. Every type named here is in `src/`; where this page and a
type disagree, ask the lead.

## Order and owners

| Step | Builder | Branch | Files |
|---|---|---|---|
| 1 | **Text rules** | `p2/text` | `src/internal/{py-space,py-fold,py-repr,py-format}.ts`, `src/voice/call-guard.ts`, `src/stage/{labels,promises}.ts` |
| 1 | **Bench** | `p2/bench` | `parity/runners/{stage,contract}.ts`, the scripted model clients, the local HTTP server, `parity/python/` and `parity/judge/` for layers 4 to 6, layer 6's format in `parity/CONTRACT.md` |
| 2 | **Stage spec** | `p2/spec` | `src/stage/{policy,moves,spec,spec-model,check,generate}.ts`, `src/stage/kits/`, `voqalize stage gen`, `check`, `schema` in `src/cli/` |
| 2 | **Cue parser** | `p2/cues` | `src/stage/cues.ts` |
| 2 | **Voice core** | `p2/voice` | `src/voice/{core,model,tool,tool-model}.ts`, new `src/voice/unit.ts`, `parity/runners/schemas.ts` (layer 6) |
| 3 | **Stage director** | `p2/director` | `src/stage/{director,mirror,messages}.ts`, layer 4 |
| 3 | **Gemini** | `p2/gemini` | `src/gemini/`, layer 5 on Gemini, the Gemini half of layer 6 |
| 3 | **OpenAI** | `p2/openai` | `src/openai/`, layer 5 on OpenAI |

A step starts when the parts it needs are joined on `phase-2`. `src/index.ts`, every other `index.ts`, `package.json` and this page
are the lead's. Test helpers carry the builder's area in their name.

A public function takes its options as `options: {…} = {}` and takes them apart inside: taken apart in the signature, the published
types lose the default, and `surface.test.ts` fails after `npm run build`.

## Text rules, for everyone

| Function | What |
|---|---|
| `casefold(text)` in `py-fold.ts` | Python's `str.casefold` |
| `pyStrip(text)`, `pySplit(text)`, `isPySpace(char)`, `PY_SPACE` in `py-space.ts` | Python's `strip()`, `split()` and `isspace()`; `PY_SPACE` is the body of a character class, for patterns |
| `pyRepr(text)` in `py-repr.ts` | `repr()` of text |
| `pyStr(value)`, `pyReprValue(value)`, `pyAscii(value)` in `py-repr.ts` | `str()`, `repr()`, `ascii()` of a JSON value: text, number, `true`, `null`, list, object |
| `formatMap(template, fields)` in `py-format.ts` | `template.format_map(fields)`, where every field is text and a missing one is empty. Throws `FormatError` on what Python refuses |
| `isWordChar(char)`, `WORD` in `py-space.ts` | what Python's `\w` takes: exactly `[\p{L}\p{N}_]`, without marks. A pattern with it needs the flag `u` |

- **Text the model reads is Python's, character for character.** The one exception: JavaScript cannot tell `2.0` from `2`. Also
  approved: `pyRepr` prints a character newer than Unicode 15.0 as it is.
- Never `\w`, `\b`, `\s`, `trim()`, `toLowerCase()` or `length` where Python's rule is meant.
- Limits and offsets that Python counts are code points. Never cut a surrogate pair.

`src/voice/call-guard.ts` holds the guard against a function call that the model wrote as text (`_looks_like_call`, `_tail_start`,
`_may_open_spoken_call`, `_Unit.release`, `settle`, `_scan`):

```ts
export const CALL_KEYS: ReadonlySet<string>              // moves.ts refuses these as verbs
export function looksLikeCall(text: string): boolean | null
export function findSpokenCall(text: string, from?: number): number   // -1 when there is none; UTF-16 index. check.ts uses it
export class SpeechGuard {
  readonly leaked: boolean | null                         // null: not known yet
  readonly said: readonly string[]                        // every piece let through, in order
  release(text: string): string[]                         // what may be spoken now
  settle(options: { readonly malformed: boolean }): string[]
}
```

It does not hold half an emoji: the turn does that on the way to the wire.

## The voice core and its two adapters

The protected methods of `VoiceCore` are the interface, as they stand in `src/voice/core.ts`. A customer's own model uses the same
ones (`test/examples/own-model.ts`), so they are public and do not change without the lead.

- **The signal.** `respond(session)` takes no turn. The core reads `currentCall()?.turn` when the generator first runs. Each model
  request has its own `AbortController`, aborted by the turn's signal and always in `finally`. That signal goes to `modelStream`.
- **Waiting.** Every wait for a model step or a tool is `raceAbort(signal, …)` or stepped by hand, never `for await`. A tool that
  finishes after the cut files nothing, and its call leaves the history.
- **After a stream ends, look at the signal.** An aborted OpenAI stream ends quietly and looks finished.
- **Copying.** The core hands `modelStream` a new array, and takes the first step at once. An adapter copies what it sends (turns,
  their part lists and the parts) before its first `await`: a finalize may edit the history in place meanwhile.
- **`raw` goes back as it came**, with thought signatures and reasoning items. The core changes a part only by `setPartText`.
- **Identity.** The core tracks turns and parts by `===`. `turnParts` returns the same part objects each time.
- **`setTurnParts([])`** leaves a turn without parts, and the core then takes it out.
- **For the bench and the tests**, `src/voice/internals.ts`, which no `index.ts` exports and the Voice core builder writes:
  `historyOf(brain): readonly unknown[]` gives the turns in order, and `setVoiceClock(brain, clock): void` sets the `Clock`, which is
  the system's until then. The runner reads a turn with `turnParts`. A Gemini turn is a `Content`. An OpenAI turn is Python's
  `Turn`: `{ role: 'user' | 'model' | 'results', parts }`, with the parts `{type: 'text', text}`, `{type: 'reasoning', …}`,
  `{type: 'function_call', call_id, name, arguments}` and `{type: 'function_call_output', call_id, output}`.
- **Tool results.** `invokeTool` gives `{ result }` or `{ error }`; `undefined` becomes `null`. Error text the SDK writes is Python's.
  The adapter turns it into what its API takes. OpenAI gets JSON text that the model reads, so it is Python's text
  (`pydantic_core.to_json`): no spaces, `NaN`, floats in Python's form. A value that JSON cannot hold becomes its text.
- **Issue 311.** Heard text never goes into a thought part: not in `onFinalize`, not when a leaked call is cut.
- **Issue 312.** A call after its unit left the history: the tool runs, no result is filed, and no follow-up is sent.
- **Finalize.** First in, first out over the units that opened speech, as in Python. A finalize with none waiting is the greeting.
- Two sockets on one brain (a redial): the units of the old call must not take the finalizes of the new one. Python has this
  fault; say what happens, and ask the lead before changing it.

**What Gemini is told about a result.** Python reads a tool's return type and sends it as `responseJsonSchema`. TypeScript's types
are gone at run time, so `tool()` has `output`, a schema that is only told to Gemini and never checked. Without it nothing is sent,
as for a Python tool with no return type.

## Stage

- Python's order of statements is the interface of the director: its callbacks may call back into it. `reenter_*` and
  `dispatch_fails_*` pin it. No locks, nothing async except `cued` and `watch`.
- `handle` never throws. Issues 308, 309 and 310 are fixed in Node (`doc/progress.md`, the brief's list): a failed queued action
  still gives the landed result and is logged at ERROR; a note that cannot be formatted is left out, the event is folded, and that is
  logged at ERROR without the values; a move abandoned inside its own `onLanded` gives the result with `late` set.
- `watch` ends at its `signal`, or when the call is over: `currentCall()?.over?.signal`, read when it starts. The adapter aborts it when
  the call closes, after the turns were cut and before `onSessionEnd`. Outside a call there is only the `signal`.
- **Logs.** What was said, a move's arguments and values from the page are at DEBUG, with Python's words. `spokenLines` in
  `parity/judge/cmd/report/rules.go` is the list. No other line changes its level.
- The spec's messages are Python's `ValueError` texts with the path in front, not pydantic's envelope.
- `sha256` and the canonical text need the source text of number defaults (`1.0`): `JSON.parse` gives it to its reviver.
- `voqalize stage schema` prints the shipped JSON file. `renderTypescript`, `renderJson` and `renderPrompt` are Python's output,
  byte for byte. `renderBrain` is Node's own.
- Kits and `stage.schema.json` are exact copies, held by a hash test. `@voqalize/stage` is no dependency.

## The bench in phase 2

- The runners are written against the public names, and record failures until the bodies land. Remove `stage`, `contract` and
  `schemas` from `layers` in `differs.yaml` when their results are the same.
- **Layer 5** runs one level below the brain, with a scripted client. Beside it, a local HTTP server checks the body that the real
  `openai` and `@google/genai` packages send.
- **Layer 6.** One case per Python model of `field_tags`. Python's side writes what each API is told: `{"source", "cases":
  [{"name", "openai": {name, description, parameters}, "gemini": {…}}]}`, with references written in place. Node's runner declares the
  same tool with zod. The judge compares meaning: it drops `title` and `$schema`, the limits that zod gives to every whole number,
  the order of keys, and reads `type: ["x", "null"]` and `anyOf` with null as one. What remains different is a finding. The Bench
  builder writes the rule and its spoiled copies; the Voice core builder, who writes the zod side, does not touch it.
- Data to bring from voqalize-go, each as a generator in `parity/python/`, a line in `make generate` and a checksum; no output is
  committed:

| Builder | Data |
|---|---|
| Text rules | `callguard`, `pyunicode`, labels and promises |
| Bench | `field_tags` for layer 6 |
| Stage spec | the Stage specs with `stage_gen.py`, `spec_corpus`. **Rename every spec named after a company or a demo, and the names inside, before it is committed** |
| Cue parser | `stage/testdata/cu` |
| Voice core | `tool_args`, as far as it is not about pydantic's lax reading |
| Gemini, OpenAI | `gemini_requests`; `openai_requests` and `tool_output` |

## Open questions

Builders add theirs here through the lead.
