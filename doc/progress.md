# Progress

The lead agent's memory. Someone new must be able to continue from this file and `AGENTS.md` alone.

## Now

**Phases 0 to 2 are merged. Phase 3 is written and merged, as the owner cut it on 2026-12-31: releasing to npm, the conformance kit, the docs. No trial
ports.** The first release, 0.1.0, is on npm since 2027-01-01.

- Phase 3: releasing to npm (PR 7), the conformance kit (PR 9), the README and `doc/guide/` (PR 10). The page for the docs site is
  merged in voqalize/voqalize (PR 328) and on the dev docs site. docs.voqalize.com shows it when `prod` there moves up to `main`.
- On npm since 2027-01-01: `0.1.0-rc.1`, uploaded by hand, then `0.1.0-rc.2` and `0.1.0`, staged by the release workflow. `0.1.0` has the code of
  `0.1.0-rc.2` and the tag `latest`. Installed from npm into an empty project: the file is the workflow's own, all 7 entry points load, the guide's
  test and the kit (17 of 17) pass, and the provenance names `release.yml` and the tag `v0.1.0`.
- **Next:** nothing is under way. The npm name `voqalize`, which `npx voqalize` would fetch where the package is not installed, is free; the owner
  has put reserving it on hold.
  Each merge of phase 3, each tag and each release needs the owner's yes.
- Phase 1: PR 3, `cb94018`. Phase 2: PR 4, `d71213f`, one commit. All work branches are deleted.
- Phase 2 passed the gate from clean clones (3,554 tests, the bench with 0 errors, no leak in the load test), and CI on the pull request and on
  `main`. Separate verifiers checked the voice core, the tool results and Stage, and then the fixes. No serious finding is open.

The real Gemini and a live call were tested on 2026-12-31, and `OpenAIBrain` with the real OpenAI on 2027-01-01, without a fault in the SDK: see
"The live test". Not tested live with OpenAI: an interruption, and a tool that the model waits for while it speaks.

The owner's standing leave: merge to `main` in this repo without asking, when the gate passes from a clean clone (run by the lead), separate
verifiers have checked the work and their serious findings are fixed, and CI is green. Still ask first about: a new difference from Python,
weakening or removing a test or marking a new exception, and a new runtime dependency. A question that does not block goes under "Open for the
owner" and is asked at the end of the phase.

## Not verified

- A live call with `OpenAIBrain`, and an interruption of the real OpenAI service.
- `runSession` on a socket of one's own with the real Voqalize service.
- macOS, Windows, TLS of our own server, real proxies, load through `serve`.
- Express, Fastify, Hono, and schema libraries other than zod.

## The live test (2026-12-31)

With scripts and a small brain that are not in this repo. The model was `gemini-3.5-flash`.

- `GeminiBrain` with the real service, driven by a script: a plain answer, one tool, two tools in one turn, wrong arguments that the model then
  corrected, odd results, and a follow-up question about what was heard before an interruption.
- An interruption stops the request: seen from a relay in between, the connection closed 1 to 9 ms after it, while the model wrote and before its
  first word. A tool that runs gets the stop signal, and its call leaves the conversation.
- The API versions `v1` and `v1beta` both take every field that these tests send. The docs still name `v1beta`, as Python uses it.
- Two live calls through `serve` on Voqalize's dev service, with a page that uses `@voqalize/stage`: the greeting, spoken questions, a tool, moves of
  the page, a move that the page refused, and two interruptions while the agent spoke. After each, the conversation had only the words that were
  heard.
- From the caller's text to the model's first words: 0.7 to 1.2 s, and about 2 s with a tool. To the first words by voice, where it could be
  measured: 1.5 to 2.6 s.
- Not seen in a live call: an interruption while the model still writes, since the answers were short.
- The end of a call reaches the brain some seconds after the page closes: Voqalize holds the call for that long, in case the page comes back.
- 2027-01-01: one call on the production service, with `0.1.0-rc.2` from npm behind `attach` and a tunnel. The token of the real signer is taken with the
  key that is built in, and a forged one is refused. The greeting, the tool, and an interruption worked. Asked what it had said before the interruption,
  the model also named things that the caller had not heard. They were in no request: a replay with the same words showed that it makes them up again.

## Known limits of phase 2

Voice. The limits of A1 are with its answer, below.
- A second request in the same turn, after a tool, still shows words that a filter blocked, as in Python.
- A blocked answer that shares words with the speech of the next one may be in a request that is made before the report comes, as in Python.
- A few unusual filters around `respond` still lose an answer that was heard: 6 of 2,304 in one set of the verifiers, 10 of about 9,000 in another.
  Python loses the same ones.
- Some small changes in `src/voice/awaiting.ts` are noticed by no test, such as conditions in `answersFirst`. The verifiers compared that code
  with Python on random conversations, with scripts that are not in this repo. `test/voice/timing.test.ts` asks for each rare case more than 100
  times, and checks which message each word is in.

Tool results.
- One with more than a million objects can block other calls for 3 to 5 s. One without an end hangs the process, as in Python.
- Object fields that E2 leaves out lose their names. A promise in a part that a limit left out is not caught.
- Dates count a few characters more for E4 on Gemini than on OpenAI. Bytes that a `toJSON` returns are a list of numbers.

Stage and app events.
- A schema whose own shape makes very many places ("the n-th key from the end") is slow for a page message with many large numbers. Only the
  customer's schema can open this.

Logs. A tool name that the model made up is logged at WARNING, as in Python.

## Phase 3

The conformance kit differs from Python's in these points (owner, 2026-12-31), each in `parity/surface.yaml`: a scenario name that does not exist is
refused, with 2, and so is an empty list of names (owner, 2027-01-01); an answer about the conversation counts only for its own question; the `barge_in` scenario listens 500 ms longer; messages that
cannot be read fail their scenario and do not end the run; `--timeout` refuses `inf` and `nan`; and a brain that begins its next speech at once, with
slow first words, is waited for and passes, where Python's kit calls it faulty now and then (owner, 2027-01-01).
- As in Python: a brain that is frozen costs up to 10 s to connect and 10 s to close, whatever `--timeout` says.
- As in Python: a brain that answers each question about the conversation twice, and also speaks on an app message, may pass
  `app_message_never_speaks`.
- Not tried: `wss://` and proxies.

The watch for a new Python release pushes a branch and opens an issue. The organization lets no workflow open a pull request.

`test/docs.test.ts` compiles every TypeScript example of the README and the guides.

## Open for the owner

- Nothing.

## The answers for phase 2 (owner, 2026-12-31)

Approved differences from Python 0.18.0. Each has a test or a bench case.

**Repairs: faults of Python that Node does not copy.**
- A1. Speech whose start was never sent waits for no report of what was heard, and leaves the history. In Python every later report of the call
  then goes to the message before the right one.
  When words of it did go out, under the start of a line that the model does not learn of, only those stay, from the end of the turn. Under the
  start of another answer our own chunks of it stay, and the rest is in the report of that answer. So a blocked answer leaves, and what the
  caller heard is kept. Speech whose start was sent is as in Python: the model's text stays until the report.
  A start that the customer's code made stands for ours: for the answer whose words are in it. Our own chunks tell whose they are, and else the
  same letters (at least half of the speech). An answer goes before a line that the model does not learn of, so that what was heard is not lost with the line.
  When such a line has a speech whose words nobody knows, the answer that waits keeps the words of that speech.
  When nobody's words are known, it is for the first answer without a start, as in Python.
  Limit: so a filter that blocks one answer, and speaks the next in other words, all made anew, has its report on the blocked one, whose words
  stay until then. Python does the same.
  Limit: a blocked answer that shares words with the speech of the next one may be in a request that is made before the report comes, as in Python.
  Limit: `VoiceCore` cannot tell what a filter did in a speech that holds an answer and lines, all in other words and cut in single letters.
  Reports are taken in the order in which speech went out, as in Python, not in the order in which it opened.
  Limit: when the customer's code speaks two answers of one turn under the start of one, passed on as it came, the report goes to that one, and the
  other keeps its text, as in Python. So the model reads those words twice.
  Limit: another request in the same turn, after a tool, still shows words that are held or were dropped, as in Python.
- A2. Two sockets on one brain (a redial): a report changes only messages of its own call.
- A3. A report that comes while the answer still runs: what the answer says after it does not count as heard until a report says so, and a call
  written as text does not bring the full text back.
- A4. A tool's result is kept as a copy. A later change by the tool does not change what the model was told.

**What the bench showed.**
- B1. When the model sends wrong arguments it reads our schema library's words, and the brain's class in place of the defining one.
- B2. `-0.0` in a tool's result reaches Gemini as `0`: Google's package writes it with `JSON.stringify`. Everywhere else `-0` stays `-0.0`.
- B3. A record whose keys are numbers: the model is told the keys as text, which is what JSON has (`KeyLitInt`, `KeyEvent`).
- B4. `a_sync_tool_is_refused` does not apply: JavaScript cannot tell a function that will return a promise.

**Smaller differences.**
- C1. A tool result that JSON cannot hold becomes the nearest thing it has: a `Map` an object, a `Set` a list, an `Error` its message, at last a text.
- C2. In the error text of a failed tool, nested data prints as an object, without the name of a class.
- C3. An error of a model's package goes on with its name, status and code. Its text is at DEBUG, without the key.
- C4. An error of `onLanded` or `onProgress` inside `handle` is logged at ERROR, and the page's result counts.
- C5. `tool()` refuses at once a name that no model API takes, and an input that is not an object with named fields.
- C6. A Stage spec's errors have our heading, and the place inside a kit (`kits.0…`).
- C7. A note template that asks for an attribute (`{name.x}`) is refused: the event counts, the note is left out, ERROR.
- C8. `tool()` has the option `output`, the schema of the result, told to Gemini only.
- C9. A tool input that contains itself: as in Python on Gemini, a clear error on OpenAI, where Python has a RecursionError.
- C10. OpenAI's keep-alive comments do not extend the timeout between two events.

**Changes.**
- D1. `maxToolHops` that is negative or no whole number is refused in the constructor. In Python there is then no limit.
- D2. A width or precision above 1,048,576 in a note template is refused, as in Go.
- D3. No Stage log line above DEBUG holds words that the page chose. The level stays.
- D4. The API's own text of a failed OpenAI answer is at DEBUG; its code stays at ERROR.
- D5. On OpenAI too, an odd tool result becomes text and does not fail the turn; half an emoji becomes U+FFFD.
- D7 (owner, 2026-12-31). Bytes in a tool's result (`Buffer`, `Uint8Array`, `ArrayBuffer`) are their text on Gemini too, as on OpenAI, and count for
  E4. They were a list of numbers. Python has base64 for bytes that are the whole result, and fails for others.
- D6. The same on Gemini: half an emoji in a tool's result becomes U+FFFD. Python sends it as it is, `\ud83d`, with httpx and with
  aiohttp (measured with google-genai 3.9.0). Of a result that contains itself the rest is kept, as on OpenAI; in Python every
  later turn then fails.
  What is left out of a result, on both brains (D5 and D6), has a sentence in its place, and a line at DEBUG:
  - an object inside itself, and from there on each one that was told before: `[left out: already shown elsewhere in this result]`;
  - a field whose getter throws, and what else throws when it is read: `[left out: it could not be read]`.

**Limits against overload.** Each has a test at the limit and just above it, and a warning in the log that names the tool or the note and the
limit, never the content. What the model reads in place of a part says that something was left out.
- E1. All padding in one Stage note together: 1,048,576 characters. Above it the note is left out, with an ERROR.
- E2. A tool's result, both brains: each list and object that comes after a million values, lists and objects counted, is left out, with
  a WARNING. Plain values of a list or an object that is being read already stay, as in Python: a flat list of 1,200,000 numbers is
  told whole. The model reads `[left out: the result has more than 1,000,000 values]`, once for neighbours in a list, and once in an
  object, as its field `[left out]`, or `[left out 2]` and so on when the object has a field of that name itself.
  Places of an array that nobody filled (`rows[id] = row`) count as well, and after the million the rest of such an array is left out (owner,
  2026-12-31). A full list still goes out whole.
- E4 (owner, 2026-12-31). A tool's result, both brains: 16,000,000 characters of text, names of fields included. Each text that is longer than
  what is left is left out, with a WARNING; a shorter one after it stays. The model reads
  `[left out: the result has more than 16,000,000 characters of text]`, once for neighbours in a list; for names that are too long, once in an
  object. Without it rows that share one long text end the process, or every later turn of the call.
- E3. A tool's result: 254 levels with the response around it, on Gemini as on OpenAI. Deeper lists and objects are left out, with a
  WARNING. The model reads `[left out: nested too deeply]`; neighbours in a list share one.

**Not changed.** A new message or an idle notice while a tool still runs, with no interruption before it, would put a call without its result
into a request, as in Python. Voqalize always sends an Interruption before each one, so this does not happen (owner). Pull requests are not
watched.

## The gate of each phase

- **Phase 1.** Layers 2 and 3 same, apart from approved differences. All 17 scenarios pass against Node's reference brain under
  the Python kit and the Go kit (published module v0.4.0). Timing checks (fast-check), socket checks (a peer that stops reading,
  half-open, a redial with two sockets on one brain, overlapping turns) and load (100 calls, 99% of interruptions silent within
  5 ms, memory back at its start) pass. Cases for issues 306 and 307, and for text taken back at an interruption.
- **Phase 2.** Layers 4, 5 and 6 same, apart from approved differences. Layer 1 has nothing pending but the conformance kit.
  Cases for issues 308 to 312. Real model keys only if the owner gives them; never commit one.

## Decisions

- 2026-12-30. A stub's body is `throw notImplemented('Name', phase)`. The lister marks such items `stub: true`, and
  the judge accepts only `pending` for them. So "same" can never hide a body nobody wrote.
- 2026-12-30. `package.json` has `"private": true` until the release phase, so nothing can be published by accident.

- 2026-12-30, owner. Public means: in a package's `__all__`, named in the docs, or reachable from those. The 81
  undocumented Python names, the underscore names and `sdk.cli` are left out, each with its reason in the map. A name the
  Go SDK offers publicly is never left out without asking. A developer can connect their own model to `VoiceCore`, so its
  provider hooks are protected methods.
- 2026-12-30, owner. `Tool`, `tool()` and `RETRY_TEXT` are public in `./voice`. The bench holds `RETRY_TEXT` to Python's text.
- 2026-12-30. An event's unknown top-level fields are refused, as in Python: the SDK compares them with the schema's
  field list, so a plain `z.object` is enough.
- 2026-12-30. A wire frame's tag is `frame`, because `RTVIFrame` has a `type` field of its own.

- 2026-12-30, owner. **Five decisions, all as recommended.** They are approved differences from Python:
  1. `attach` takes an optional `signal`. On abort it accepts no new call and closes the running ones after `onSessionEnd`.
  2. On an interruption, queued speech that was not sent is thrown away. Only the text of turns up to the interruption: never a
     newer turn's text, nor a start, an end or any other frame. It still counts as `generated`; text dropped because the queue
     was full does not (issue 307). A bench case for each.
  3. Every list is refused as `init`, also `[]` and a list of pairs, which Python's `dict()` takes.
  4. Small ones: config is checked in `configure()`; a lookup of something unknown gives `undefined` (`StageSpec.get`, `slice`,
     `event`, `Mirror.version`); `WireSerializer` is synchronous; `aclose` is `close`, `seconds` is `elapsedMs`, test keys are
     PEM text.
  5. From the brief's section 4: `AppEvents` infers its types; `modelStream` and `run` take a signal; `BrainServer` takes a
     factory and requires `expectAgent`; the actions example has a default case; `SessionSocket` is a public name.

- 2026-12-30, owner. **Numbers and odd inputs: two more approved differences.**
  1. How plain numbers look, equal in value: `2.0` is `2`, `-0` stays `-0`, and `voqalize types` writes `1.0` as `1`.
     The JSON text `-0` in a field for any number is the int 0 in Python, and the model reads `0`. Here it reads `-0.0`, because
     `JSON.parse` gives the same number for `-0` and `-0.0`. A field for whole numbers has 0 in both.
  2. Node refuses these, which Python takes: a token whose JSON is UTF-16 or UTF-32; a public key marked for RSA-PSS; `true` for
     a whole number in a wire frame; JSON nested more than 2,000 levels deep; an app event with a whole number above 2^53, or with
     `NaN` or an infinity in a field for decimals.
  Conditions: a refusal never ends the process or touches another call. A refused app event is dropped and the call goes on; a
  bad token or key refuses only that call. Each refusal logs a clear reason and the field's name, never the value. For a whole
  number above 2^53 the message says to send long ids as text, and so do the docs of app events. Each input has a bench case or
  a unit test. **Text the model reads stays Python's, except where JavaScript cannot tell 2.0 from 2** (phase 2).

- 2026-12-31, owner. **Three more approved differences**, where Python's result is an accident of asyncio's order or of its Unicode table:
  1. What waits when a call ends is dropped, all of it. Python drops the first and starts the later ones for a moment. A dropped app
     message is logged at WARNING with its type only, never its data; other messages at DEBUG. The docs say that an event sent in
     the same instant as the hang-up may not arrive.
  2. Inside one instant, two turns woken by the same event may take turns in another order, and an interruption in the same burst
     as an answer cuts it a moment sooner (40 of 9,000 random sessions).
  3. `pyRepr` writes characters newer than Unicode 15.0 as they are; Python 3.12 writes an escape such as `\U0001fae9`. It may reach
     text that the model reads.
- 2026-12-31, owner. **Answers to the smaller questions.** The first three differ from Python, each with a test:
  1. `configure` and `cancelSpeech` fail at once with an `AbortError` when the connection is closed, also inside `onSessionEnd`. One
     that waits fails when the connection goes, under `serve` too, whose calls end only when it is back. The same after the call, on a session that somebody kept.
  2. `stt.patience` that is no whole number is a `ConfigError` at once.
  3. A call whose `init` cannot be used (no object, no JSON, too deep) is closed at once: an ERROR line and a fatal error to Voqalize
     say why, without the value. A bad second start does nothing to a call that runs.
  4. `voqalize types` keeps its error for a shape shared by an action and an event with a field that may be left out but not be null.
  5. The log line of a call for another agent keeps that agent's id, as Python's does.

- 2026-12-30, lead. `attach` pings every accepted socket (20 s, 20 s timeout), or an idle call whose peer vanished would stay for
  ever. A Python brain gets this from the server it runs under. `runSession` on a customer's own socket does not ping, as in
  Python. The owner is told.

- 2026-12-30, lead, from the brief's design rules. `runSession` drops a socket that nothing has left for 40 s, and waits at most
  5 s to send the last messages. In `serve`, too many control frames end that session only; in Python they end the agent.
  `attach` refuses the same path twice, and answers 404 on another path when nobody else listens for upgrades.

## Known limits of phase 1

- `1e20` in an app event's field that takes anything, or text or a number, is refused like a long id: JavaScript cannot tell it from
  a whole number. A whole number of more than 308 digits arrives there as `Infinity`.
- A schema that names itself (`z.json()`) uses up the stack inside zod at about 1,250 levels. The event is dropped or the action
  throws, with the reason; the call goes on.
- An abort signal that a customer derives from `turn.signal` (`AbortSignal.any`) is not guarded: its listener that throws ends the
  process, as Node has it. The doc comment says so.
- As in Python: one text message, or one shorter than 16 bytes, from the relay ends `serve` for all its calls; a wrong
  `cortexUrl`, or a token with a line break, is retried for ever with a WARNING.
- A brain that yields for ever without waiting blocks the process. On Node 22 calls start but turns fail (`Promise.try`).
- Not tried: a token from the real signer, the real Voqalize service, TLS, real proxies, Express, Fastify, Hono, schema libraries
  other than zod, Windows, macOS, load through `serve`.

## Environment check (2026-12-30)

Node 26.15.1 (checksum verified), Go 1.27.5, uv with Python 3.12, 4 cores, 15 GB. Pushing works to both repos.
`make parity-cases parity-stage parity-contract` passes in an unchanged clone of voqalize-go `ba604ab`, in 49 s.

## Log

- 2026-12-30. Base committed: package, compiler settings, `Clock`, CI, the exact proto of `python-sdk-v0.18.0`.
- 2026-12-30. Joined `p0/surface`: 1,163 Python items listed (1 same, 5 differs, 964 pending, 193 left out), 62 names only in
  Node. 72 tests pass. `surface-map.ts --settle` marks what landed without checking behaviour: read its diff.
- 2026-12-30. Joined `p0/runner`. Settled = 3 quiet `setImmediate` rounds with no async resource outstanding: 1,000 of 1,000
  repeats as expected, idle and under load; a 1-round rule is caught. It cannot see `Atomics.waitAsync`,
  `WebAssembly.compile` or native addons. Skeleton started on `p0/skeleton`.
- 2026-12-30. Joined `p0/judge` (shared bench at voqalize `c6b51c8`). Rerun by the lead: the judge's tests, the self-check (Python
  as Node all same, 25 spoiled copies refused) and `check-go` (every verdict is the one Go's own judge gives).
- For phase 1: `turn_step_number_like_keys` needs Python's order of `counts` in the bytes, but a JavaScript object puts
  number-like keys first. The codec must write that map by hand.
- For phase 2: check that the rule `spoken_text_at_debug` covers no more than the owner's difference 11 (it also covers the
  page's hello URL and outcome details). Layer 6 has no rules yet.
- 2026-12-30. Joined `p0/skeleton`: 1,005 Node items, 243 stubs. Map: 551 same, 99 differs, 248 pending, 265 left out. "Same" was
  settled by reading, and says nothing about behaviour. One character changed in `RETRY_TEXT` fails the map check and the judge.
- 2026-12-30. Two verifiers. Skeleton, clause by clause: 13 findings, all fixed or in the seams (the worst: `serve` had lost
  `authorizationProvider`). Judge, broken on purpose: 8 holes and 19 unnoticed changes, all closed (the worst: large numbers
  were compared as floats, which hides JavaScript's own rounding). No verdict on Go's results changed.
- 2026-12-30, owner. **The bench lives here, and nowhere else.** voqalize/voqalize#317 was closed without merging. Data Python can
  produce is generated from the PyPI package and held to checksums. Judged at the move: the generated files are byte for byte
  those that were committed, and Go's results get the same verdicts, item by item.
- Left out of the bench for now. Phase 1: the relay, the test brain and the data of `pyjson`, `brainjwt`, `app_events`,
  `conformance`, `types`. Phase 2: the Stage specs with `stage_gen.py`, and `callguard`, `pyunicode`, `field_tags`, `tool_args`,
  `tool_output`, `gemini_requests`, `openai_requests`, `stage`. `parity/CONTRACT.md` says where they are.
- For phase 1: the token cases of `brainjwt` use new keys each time, so they cannot have a checksum as they are. Give the
  generator fixed test keys.
- For phase 2: many Stage specs are named after demos of made-up or real companies. Rename them before they come here.
- 2026-12-30. Phase 0 merged. Phase 1 builders started on `p1/{wire,turns,session,hosting,reference}`, worktrees in
  `/home/user/wt/p1-*`; they join in `claude/charming-shannon-l4wqls`, which goes to `main` after the gate.
- 2026-12-30. Phase 1 joined on `phase-1` (40720e0): 1,420 tests pass, bench PASS. Three verifiers started: `clause` (done: 9 findings,
  1 serious; with their builders), `random`, `broken`. Next: fixes on `p1/*`, join again, gate, one pull request per part.
- 2026-12-30. Verifier `random` done: 87,000 random sessions against Python, no fault in turns, speech or closing. Three serious
  findings, each one customer mistake that ends the process: an async factory or token provider that rejects (hosting), a
  throwing abort listener on `turn.signal` (turns), a thrown value that cannot be printed (session). With their builders. Must be
  fixed before phase 1 is merged.
- 2026-12-30. All three crashes fixed and checked by the lead with the verifier's scripts. All five parts joined again on `phase-1`.
  Verifier `broken` still runs.
- 2026-12-30. Verifier `broken` done: 148 changes on purpose, 27 unnoticed, no fault in the code. The missing tests are with hosting
  (`src/`) and reference (bench and CI). Then: join, gate from a clean clone, one pull request per part, CI, merge.
- 2026-12-30. Hosting's missing tests are joined. A test of the 2,000-level limit failed at random: vitest's own `toEqual` used up
  the stack, not the SDK. Deep trees are now compared with `test/support/flat.ts`. Waiting for: bench and CI gaps (reference), and
  the owner's answer to the two questions that hold the merge.
- 2026-12-30. Gaps in the bench and CI closed (reference). **Gate run by the lead from a clean clone of 8c1f433, all passed:** generated
  data matches its checksums, wire types, typecheck, 1,777 tests in 93 files, package check, 1,000 settle repeats and the weak rule
  caught, interface list, whole calls with Python's kit and Go's, judge PASS with 0 errors, 3 x 100 calls with memory back at the start,
  bench lint, tests and self-check. One pull request for the phase: the five parts do not build without each other.
- 2026-12-30. Pull request 3 opened. CI's first run failed on one socket test, not on the SDK: it took the system's network buffers to
  be as small as ours, and CI's took more. It now measures the rule itself: nothing of a cut turn goes to the socket after the
  interruption. Shown: the old test fails when the peer takes more, the new one does not, and a queue that is not cleared, or only
  in part, fails it.
- 2026-12-31. The owner's answers built in, each line of them broken on purpose.
- 2026-12-31. Phase 2: the last two fixes joined, then three verifiers. They found, and it is fixed with tests: a report on the wrong message when
  speech left in another order than it opened; a customer's start given to a blocked answer; a rewritten answer lost beside a line; bytes as keys of
  a `Map`; a failing promise inside a tool's result that ended the process; a 1 MB page message in a union of many kinds that blocked all calls for
  seconds; a page that could name a class in an INFO line. The owner approved E4, the counting of unfilled places (E2) and D7.
- 2026-12-31. Phase 2 merged as `d71213f`. Work branches deleted.
- 2026-12-31. The live test with the real Gemini and two calls on Voqalize's dev service: no fault in the SDK. OpenAI is still open.
- 2027-01-01. `OpenAIBrain` spoke an answer twice when the model wrote it as `commentary` and again as `final_answer` in one response. Fixed in
  Python first (`voqalize-agent-sdk` 0.19.0), then here and in Go by the same rule: commentary is spoken only when no other message follows it in
  the response (`src/openai/response.ts`). The pin moves to 0.19.0. Tested with the real OpenAI service, `gpt-6-luna`, in two conversations with
  tools: doubled answers and empty final ones came, and each was spoken once. The recorded responses, replayed through the Go SDK, gave the same
  speech, calls and requests.
