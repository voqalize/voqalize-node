# AGENTS.md

Guidance for coding agents and people changing this repository. `doc/progress.md` says where the build is now.

## What this is

The Node.js brain SDK for Voqalize, in TypeScript. A *brain* is a small server program: it receives what the
user said as text, and streams back what to say and what to do on screen. Voqalize opens one WebSocket to it per
call and runs the microphone, speech recognition, voice and avatar.

**Python is the reference.** `voqalize-agent-sdk` 0.18.0 (tag `python-sdk-v0.18.0` of
[voqalize/voqalize](https://github.com/voqalize/voqalize), folder `sdk/python/src/voqalize/sdk`) decides every
question of behaviour, unless `parity/surface.yaml` or `parity/differs.yaml` records an approved difference.
The Go SDK (`voqalize/voqalize-go`) is useful for finding traps. It is not the reference.

| Pin | What it fixes |
|---|---|
| `proto/PIN` | the tag that `proto/voqalize/frames/frames.proto` is an exact copy of. Never edit the proto by hand |
| `parity/PIN` | the Python package the bench runs against, from PyPI. `parity/generated.sha256` holds a checksum of all it writes |
| `.node-version` | Node. Below 26.15.1, `JSON.parse` has a critical flaw (CVE-2026-143945) |

## Folders

| Folder | What it holds |
|---|---|
| `src/index.ts` | the public core, and nothing else. Importing it must not load a model package |
| `src/hosting/` | `runSession`, `attach`, `serve`, the token check |
| `src/internal/` | turns, queues, the writer, the clock, call context, text rules. Never exported |
| `src/wire/` | frames, config, the codec; `gen/` is generated and committed |
| `src/stage/`, `src/voice/`, `src/gemini/`, `src/openai/` | Stage's brain half, `VoiceCore`, the ready-made brains |
| `src/conformance/`, `src/cli/` | the conformance kit and the `voqalize` command |
| `parity/` | the bench: cases, Python's side, the judge, our runners, `surface.yaml`, `differs.yaml`, `pins/`. See its `AGENTS.md` |
| `test/` | unit tests, named after the Python tests they port |
| `doc/` | `progress.md` and one `phaseN-seams.md` per phase: who owns which file, and the internal interfaces |

## Commands

```sh
npm ci
npm run typecheck        # src, test and parity
npm run build            # dist/, what is published
npm test                 # vitest; npx vitest run test/x.test.ts for one file
npm run parity:generate  # what Python does -> parity/generated/, not committed (needs uv). Before npm test
npm run test:load        # 100 calls in one process: silence, latency, leaks
npm run parity           # run every runner, then the judge (needs Go 1.26+)
npm run mutation         # Stryker over src/internal, minutes long, in no other check; -- -m FILE for one file
```

Node runs `.ts` files directly (`node parity/runners/surface.ts`), so write only erasable TypeScript: no enums,
no parameter properties, no decorators. Import with the `.ts` ending. No top-level `await` in `src/`.

## The bench

A runner writes down **what happened**, never a verdict. One judge, in `parity/judge`, compares.
The formats are in `parity/CONTRACT.md`, which is binding.

- Python must pass a case first. If it does not, the case is wrong, unless it is a known Python bug.
- An approved difference has a reason **and** a pinned result. A second change inside it still fails.
- **A case that did not run is an error.** A layer with no Node runner yet is listed as pending, with its phase.
- A name whose body still throws `notImplemented` is `pending` in `surface.yaml`. It cannot be marked done.
- Read case files with the lossless reader: they hold 2^64-1, `-0.0`, `1e+16` and `NaN`.
- What Python writes is not committed: `parity/generated.sha256` has its checksums, and CI fails if one changes. The
  generated files of our own (`src/wire/gen`, `parity/surface/node.json`) are committed, and CI fails if they change.
- When you break something on purpose, a test must fail. If none does, add one.
- Never weaken a case or a test to make Node pass. Fix the SDK, or ask the owner about a new difference.

## Design rules

**Turns.** One `AbortController` per turn. On an interruption, in the same step: mark the turn cut, abort, call
`return()` on the generator without waiting, attach a catch. Step generators by hand, never with `for await`, and
check for the cut after every step: nothing from a cut turn reaches the wire. Run every `next()` and `return()`
inside the turn's `AsyncLocalStorage` context. Old cleanup may overlap the next turn, so key history by speech id.
Start the greeting, turns and app messages in arrival order; send the greeting as one burst. App messages may
overlap. Hold a trailing high surrogate until the next chunk. Settle or abort a turn's controller at its end.

**Isolation.** One brain's error never ends another call: wrap every call into customer code, for thrown errors
and rejected promises. Every promise the SDK returns already has a catch on it. Never install a process-wide
handler silently. Bind emitter and abort listeners to the session's context.

**Sockets.** `ws` both ways, `perMessageDeflate: false`, `maxPayload` 1 MiB. Pause the socket or attach the
listener before any `await`. Keep frames in our own two queues (priority 32, ordinary 256; only new speech chunks
and app messages are dropped) and hand `ws` at most 64 KiB. Ping every 20 s with a 20 s timeout on the outbound
side; `terminate()` a dead peer. A peer that stops reading must not hold a session open. Refuse a call by
accepting, then closing with 4000. Outbound: 401, 403 and 4000 are final; the rest reconnects from 0.1 s, doubling
to 60 s, with 10% jitter.

**Data.** `@bufbuild/protobuf` only. Session ids are `bigint` inside the codec, numbers in the brain API. Sort
`TurnStep.counts` by UTF-8 bytes, a name after the longer ones that start with it. Never use `\w`, `\b` or `\s` alone in text rules: they do not match Python.
Stage offsets count code points.

**Models.** Always abort a request in `finally`. Check the signal after a stream ends. A tool that returns
`undefined` sends `null`. Copy history before building a request. Run tool calls one after another, in order.

**Time.** Take a `Clock` (`src/internal/clock.ts`). SDK code never calls `Date.now()`, `performance.now()` or
`setTimeout`, and never uses `timers/promises` or `AbortSignal.timeout`. Tests never sleep.

**Interface.** Python's names, camelCase for callbacks and methods, wire strings unchanged. Optional options are
`?: T | undefined`. Tell objects apart by a `type` tag, not `instanceof`. Times are numbers ending in `Ms`. Text
the model reads is identical to Python, character for character.

## Working rules

- Merge to `main` only when the phase's gate passes from a clean clone, separate verifiers have checked the work and their
  serious findings are fixed, and CI is green. Never tag, publish to npm or release without the owner's yes.
- A new difference from Python, a weakened or removed test and a new exception need the owner's yes. Explain it in plain words, with options and a recommendation.
- Report what you verified and what you did not. If a test fails, show it.
- No fallbacks or aliases for imagined older clients. This SDK has no old users.
- **This repo is public.** No customer names, private links, keys or call contents. Log spoken text, tool
  arguments and event values at DEBUG only.
- All changes go in this repo. voqalize/voqalize and voqalize/voqalize-go are read, and get no pull requests from here.
- Do not commit data that Python can produce. Bring the data of a phase when that phase starts.
- Two runtime dependencies: `ws` and `@bufbuild/protobuf`. Ask before adding another.
