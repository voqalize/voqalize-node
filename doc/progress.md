# Progress

The lead agent's memory. Someone new must be able to continue from this file and `AGENTS.md` alone.

## Now

**Phase 1, the core.** Phase 0 is merged. The owner has given leave to merge to `main` in this repo without asking, when the
phase's gate passes from a clean clone (run by the lead), separate verifiers have checked it and their serious findings are
fixed, and CI is green. Phase 1 is merged before phase 2 starts. After phase 1 go straight on to phase 2; **after phase 2,
stop**. No phase 3, no npm, no tag, no release.

Still ask first about: a new difference from Python, weakening or removing a test or marking a new exception, and a new
runtime dependency. A question that does not block goes under "Open for the owner" and is asked at the end of the phase.

**State:** built, joined, verified; the gate passed from a clean clone of 8c1f433. The merge waits for the owner's answer to the two
questions marked "Holds the merge". Then: record the answers under Decisions, send the phase 1 report, start phase 2.

## Open for the owner

- `configure` or `cancelSpeech` called inside `onSessionEnd` when the socket is already closed: no answer can come. Python waits until
  its limit runs out; Node does the same. Should it fail at once instead? Not blocking. (After an `End` with the socket still
  open an answer can come, and both take it.)
- `stt.patience: 5.5`: the check accepts it, but the wire holds whole numbers, so `configure` fails only after 10 s, as in Python.
  Refuse it at once with a `ConfigError`? Not blocking; Node does as Python for now.
- One shape used by an action and an event, with a field that may be left out but not be null: `voqalize types` stops with an
  error that says how to fix the schema. Python has no such case. Keep the error? Not blocking.

- A call for another agent is refused, and the log line names that agent's id, as Python's does. It shows a wrong setting at once.
  Keep it, or leave the id out, as for the refused inputs? Not blocking.
- A refused `init`: the brain never starts and the socket stays open and silent until Voqalize closes it, as in Python. Close it at
  once instead? Not blocking.
- **Holds the merge of phase 1.** What waits when a call ends: app events and user messages that wait for a slow `onSessionStart`
  or `greet` (or arrive in the same instant as the end). Node drops them all, with a DEBUG line. Python drops the first and
  delivers the later ones until their first real wait, an accident of asyncio's order. Recommended: accept.
- **Holds the merge of phase 1.** Order inside one instant: two turns woken by the same event may take turns in another order, and
  an interruption in the same burst as an answer cuts it a moment sooner. 40 of 9,000 random sessions. Recommended: accept.
- **Before phase 2.** `pyRepr` and characters newer than Unicode 15.0 (10,615 of them, such as the newest emoji and rare scripts):
  Node prints them, Python 3.12 writes an escape such as `\U0001fae9`. Python versions differ among themselves in the same way. It can
  reach text the model reads. Recommended: accept.
- For information, a fault that Node shares with Python: a brain takes back a piece of speech, then begins another without ending
  the first. When Voqalize never answers the cancel, the first never gets its end. Found by the timing checks. Not blocking.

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
  2. Node refuses these, which Python takes: a token whose JSON is UTF-16 or UTF-32; a public key marked for RSA-PSS; `true` for
     a whole number in a wire frame; JSON nested more than 2,000 levels deep; an app event with a whole number above 2^53, or with
     `NaN` or an infinity in a field for decimals.
  Conditions: a refusal never ends the process or touches another call. A refused app event is dropped and the call goes on; a
  bad token or key refuses only that call. Each refusal logs a clear reason and the field's name, never the value. For a whole
  number above 2^53 the message says to send long ids as text, and so do the docs of app events. Each input has a bench case or
  a unit test. **Text the model reads stays Python's, except where JavaScript cannot tell 2.0 from 2** (phase 2).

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
