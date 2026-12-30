# Progress

The lead agent's memory. Someone new must be able to continue from this file and `AGENTS.md` alone.

## Now

**Phase 0, bench and skeleton. Waiting for the owner.** Everything is in this repo, by the owner's decision of 2026-12-30.

| Part | Branch | Owns |
|---|---|---|
| Bench | `p0/bench`, a pull request of its own | `parity/{PIN,CONTRACT.md,AGENTS.md,Makefile,cases,stage,contract,python,judge}`, `parity/generated.sha256`, `.github/workflows/parity.yml` |
| Skeleton, on top of it | `claude/charming-shannon-l4wqls`, voqalize-node#1 | everything else |

Only the lead edits `package.json`, the lock file, the `tsconfig` files, `.github/`, `src/`, `AGENTS.md` and this file
while builders work.

The shared agreements are in `doc/phase0-seams.md`.

## Open for the owner

- `attach` cannot be told to stop, so a server that shuts down cannot end its calls. Proposal: an optional `signal`, as
  `serve` has. The other open questions, each with a proposal, are at the end of `doc/phase1-seams.md`.

- When the user interrupts, should queued speech that was not sent yet be thrown away? Python sends it. Proposal: throw it
  away. `Lanes.removeChunks` is there, and nothing may call it before the answer.

## Phases

| Phase | What | State |
|---|---|---|
| 0 | Bench and skeleton | in progress |
| 1 | Core: wire, token, turns, session, hosting, reference brain | not started |
| 2 | Stage, voice core, Gemini, OpenAI | not started |
| 3 | Conformance kit, docs, trial ports, publishing | not started |

Each phase ends with a gate run from a clean clone, a pull request, and the owner's yes.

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
