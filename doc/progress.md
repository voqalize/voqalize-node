# Progress

The lead agent's memory. Someone new must be able to continue from this file and `AGENTS.md` alone.

## Now

**Phase 0, bench and skeleton. Step 2: three builders in parallel.** Integration branch in both repos:
`claude/charming-shannon-l4wqls`.

| Part | Branch | Owns |
|---|---|---|
| Judge and data | voqalize/voqalize `claude/charming-shannon-l4wqls`; here `p0/judge` | `sdk/parity/` and its CI there; here `parity/SHARED_PIN`, `parity/fetch-shared.ts`, `parity/differs.yaml`, `parity/pins/`, `parity/judge.ts` |
| Interface lister | `p0/surface` | `parity/runners/surface*`, `parity/surface.yaml`, `parity/surface/` |
| Case runner | `p0/runner` | `parity/runners/{frames,wire,lossless,settle}*`, `parity/runners/{fake,scripted}/` |

Only the lead edits `package.json`, the lock file, the `tsconfig` files, `.github/`, `src/`, `AGENTS.md` and this file
during step 2.

The shared agreements are in `doc/phase0-seams.md`.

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

## Environment check (2026-12-30)

Node 26.15.1 (checksum verified), Go 1.27.5, uv with Python 3.12, 4 cores, 15 GB. Pushing works to both repos.
`make parity-cases parity-stage parity-contract` passes in an unchanged clone of voqalize-go `ba604ab`, in 49 s.

## Log

- 2026-12-30. Base committed: package, compiler settings, `Clock`, CI, the exact proto of `python-sdk-v0.18.0`.
