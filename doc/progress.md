# Progress

The lead agent's memory. Someone new must be able to continue from this file and `AGENTS.md` alone.

## Now

**Phase 0, bench and skeleton. Step 2: three builders in parallel.** Integration branch in both repos:
`claude/charming-shannon-l4wqls`.

| Part | Branch | Owns |
|---|---|---|
| Judge and data | voqalize/voqalize `claude/charming-shannon-l4wqls`; here `p0/judge` | `sdk/parity/` and its CI there; here `parity/SHARED_PIN`, `parity/fetch-shared.ts`, `parity/differs.yaml`, `parity/pins/`, `parity/judge.ts` |
| Interface lister (joined) | `p0/surface` | `parity/runners/surface*`, `parity/surface.yaml`, `parity/surface/` |
| Case runner (joined) | `p0/runner` | `parity/runners/{frames,wire,lossless,settle}*`, `parity/runners/{fake,scripted}/` |

Only the lead edits `package.json`, the lock file, the `tsconfig` files, `.github/`, `src/`, `AGENTS.md` and this file
during step 2.

The shared agreements are in `doc/phase0-seams.md`.

## Open for the owner

- Go offers the neutral tool type and the retry text publicly, so these 9 names stay "not decided" in
  `parity/surface.yaml`: `voice._RETRY_TEXT`, and in `_portable` the module, `declare`, `Tool` and its 5 members. Proposal:
  `voqalize/voice.RETRY_TEXT`, `tool()` and `Tool` in `voqalize/voice`.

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
