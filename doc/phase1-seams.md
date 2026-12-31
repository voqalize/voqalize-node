# Phase 1 seams: the core

What the five phase 1 builders agree on. Every type named here is in `src/` already; where this page and a type
disagree, the type counts: ask the lead. The skeleton holds every public name with its real type. A body nobody has
written calls `notImplemented('Name', phase)`.

## Rules for builders

- Fill bodies. Do not change a public signature or an internal interface below without the lead: others build on it.
- A parameter that a stub does not use is written `_name`. Drop the underscore when you write the body: the name shows
  in the published types.
- After a body lands, run `node parity/runners/surface.ts`, then `node parity/runners/surface-map.ts --settle`, and read
  the diff. `--settle` marks a name `same` because it is no stub, not because it behaves the same. That is your check.
- A member that only half works keeps its `notImplemented` until it is whole.
- `src/index.ts` and the other `index.ts` files are the lead's. Ask for an export.
- Tests go in `test/`, named after the Python file they port: `unit/test_engine.py` -> `test/unit/engine.test.ts`. Port
  every test. A test that cannot exist in Node is listed in the file's first comment, with the reason.
- `test/examples/` must keep compiling, `must-not-compile.ts` too. `scripts/check-package.sh` must keep passing.

## Working together

- Each builder has a branch `p1/<part>` and a worktree. Its pull request goes to `claude/charming-shannon-l4wqls`, where the
  lead joins the parts. That branch goes to `main` when the gate has passed.
- `parity/surface.yaml`, `parity/surface/node.json`, `parity/generated.sha256`, `parity/Makefile` and `parity/differs.yaml` are
  touched by several. Keep changes there to your own lines. On a conflict in `node.json`, run the lister again.
- Data that Python makes for a part's tests: a generator in `parity/python/`, a line in `make generate`, its output in
  `parity/generated/` (ignored) and one checksum. A test that needs it fails when it is missing; it does not skip.

| Builder | Brings from voqalize-go |
|---|---|
| Wire and token | the data of `pyjson` and `brainjwt` (with fixed test keys, or a checksum is impossible) |
| Session | the data of `app_events` and `types` (`internal/tsgen`) |
| Reference brain | the data of `conformance`; the relay and Python's test brain, for layer 7 |

## Who owns what

| Builder | Files |
|---|---|
| **Wire and token** | `src/wire/{serializer,frames,errors,vocabulary,config}.ts`, `src/hosting/{token,keys}.ts` |
| **Turns** | `src/brain.ts`, `src/events.ts`, `src/internal/{turn,lanes,writer,runner,brain-adapter,brain-session,context,text,clock,system-clock,connection}.ts`, the timing checks |
| **Session** | `src/{session,actions,app-events,schema,errors,log}.ts`, `src/internal/{session-core,logger,py-repr}.ts`, new `src/internal/config-rules.ts`, `src/cli/{main,commands}.ts` with new `src/cli/types.ts` |
| **Hosting** | `src/hosting/{run-session,attach,serve,connection,channel,options}.ts`, `src/wire/transport.ts` |
| **Reference brain** | `src/conformance/reference.ts`, new `parity/runners/calls.ts` (layer 7), the socket fault tests, the load check |

The **Reference brain** builder need not wait for the others. Now: the answers in `reference.ts` with unit tests that call
the callbacks with a small fake `Session`; the layer 7 runner, proven by running the Python kit's suite and the Go kit's
against Python's own reference brain; the fault proxy and the load client, proven against a plain `ws` server. Waits for
Session: `ConformanceState` and `OpenPanel`, which need `defineAction`. Waits for `runSession` (Wire, Turns, Session and
Hosting together): the 17 scenarios, the socket fault tests and the load check against Node. Waits for `serve` and Hosting's
port of `fakes/cortex.py`: the `e2e_cortex` tests.

`src/wire/transport.ts` is in the wire folder because Python has it there, but it is reconnecting and keepalive, so it is
Hosting's. `src/wire/gen/` is generated and nobody edits it. `src/internal/clock.ts` and `not-implemented.ts` are finished.

## How a call runs

```
socket ── Connection ──► WireSerializer.deserializeMessage ──► SessionRunner.enqueueInbound
                                                                  │ Lanes (in)
                                                                  ▼ one frame at a time
                                                            BrainAdapter.handleFrame ──► Brain, TurnRun
                                                                  │                         │ Session methods
                                                                  ▼                         ▼
socket ◄── Connection.send ◄── SocketWriter ◄── Lanes (out) ◄── Emitter.send ◄────── SessionCore
```

`hostSession` in `src/hosting/run-session.ts` puts these together for one socket. `serve` uses the same `SessionRunner`
and `BrainAdapter`, one per session, and `MultiplexedWire` in place of `Connection` and `SocketWriter`.

## The interfaces between them

### Clock (`internal/clock.ts`)

`now()` for durations, `wall()` only for the token, `setTimer()`. It is passed in, never imported, by everything but the
three public functions `runSession`, `attach` and `serve` and by `verifyToken`: each is one line that calls its `…With`
or `…At` form with `systemClock`. `serve` also takes `random` for the jitter.

### Frames and codec (`wire/frames.ts`, `wire/serializer.ts`)

- A frame's tag is `frame`, with Python's class name. `RTVIFrame.type` is the RTVI type.
- Ids and counts are `bigint` in frames, `number` in the brain API. `SessionCore` and `BrainAdapter` convert, with
  `Number()` and `BigInt()`, and nothing else does.
- `serialize` accepts any object with the right `frame` and fields. It does not use `instanceof`.
- `deserialize` is strict; `deserializeMessage` returns null for a body this version does not know. Unknown capabilities
  are dropped, an unknown error code reads as `unknown`, an unknown RTVI type is a `MalformedFrameError`.
- `init` and `data` are parsed values. `SessionStartFrame.initJson` is the text as it came, `'{}'` when it was empty, and
  `serialize` ignores it. The codec takes any JSON value as `init`, as Python's does. JSON text that Python reads and
  `JSON.parse` does not (`NaN`, `Infinity`) must be read.
- `isPriority` and `isDroppable` say which lane a frame takes. `TurnStep.counts` is sorted by UTF-8 bytes, but a name comes after the longer ones that start with it.
- What cannot be carried (a float in a whole-number field, a value JSON cannot hold) throws `MalformedFrameError`.
  `SocketWriter` logs it and goes on.

### Token (`hosting/token.ts`)

`verifyTokenAt(token, sessionId, options, clock)` returns the claims or null, and never throws for a bad token.
`allowUnverified` returns `{}` without looking. It does not compare the agent: `runSessionWith` does, against
`expectAgent`, and throws `SessionRejected`. An empty `expectAgent` (`''` or `[]`) is a `RangeError`, not "accept all".
`keyId(pem)` gives the `kid`. A token without `kid`, or with an unknown one, is tried against every key.

### Connection (`internal/connection.ts`)

One open socket. `open(handlers)` is called before any `await`. `message(null)` is a text message: it is logged and
skipped. `closed()` comes once. For a `Channel`, `bufferedAmount` is `Infinity` while a `send` has not settled and 0 otherwise:
it takes one message at a time, and the rest stays where it can be taken back. `SocketWriter` looks again whenever a `send`
settles; one that rejects means the socket is gone, and nothing more is written, as in Python. Tests of Turns and
Hosting write a fake of this interface; `parity/runners/fake/socket.ts` is a fake of `ws` itself.

### Lanes, runner, writer (`internal/{lanes,runner,writer}.ts`)

- `Lanes.put` returns false when the frame was dropped. More than 32 priority frames throw. The runner tells `onError`
  once per episode, with code `overload`, not fatal; the episode is over when the depth is at most half.
- `SessionRunner.enqueueInbound` hands a `ResponseFrame` to `SessionAdapter.settleResponse` at once: the feeder is
  usually inside the callback that waits for it.
- `Emitter.send` and `SessionRunner.send` pass on what `Lanes.put` says: false when the frame was dropped, also because the
  session is over. The adapter adds a chunk to `generated` only on true (issue 307).
- `removeChunks(speechIds)` takes the chunks of these pieces of speech out of the ordinary lane and returns them in order;
  starts, ends and every other frame stay. A chunk does not name its turn, so the adapter, which mints the speech ids,
  collects the ids of the turns through the watermark, and calls it when an `InterruptionFrame` comes (the owner's decision 2).
  **What it takes out still counts as `generated`**: the user cut the speech off, so `interrupted` must be true. Only a chunk
  that was dropped because the queue was full does not count (issue 307). A newer turn's chunks are never touched. The runner
  checks afterwards whether the congestion episode is over, as after `popOut`. One bench case for each of the two.
- The outbound queue goes from empty to not empty: `RunnerHost.signalReady`, synchronously. The host calls
  `SocketWriter.ready()`, which pops with `popOut()` while `bufferedAmount` is under 64 KiB.
- `SessionRunner.cancel()` resolves when `onSessionEnd` has finished, also when an `EndFrame` had begun the closing.
  `runSession` returns only then. After an `EndFrame` or a `CancelFrame`, `RunnerHost.closeSession` is called.
- `SessionRunner.send` drops everything once the session is over. The host then calls `SessionRunner.release()`, last of
  all: it empties the outbound queue, so that a brain that somebody keeps does not keep the text of its call.
- After an `EndFrame` or a `CancelFrame`, `runSession` returns when closing is complete: `onSessionEnd` has finished or used up
  its 5 s, and what was queued before is with the socket. It does not wait for the peer. Python waits for the next socket
  event. Settled by the owner; pinned in `teardown_on_end`, `lane_cancel_overtakes_queued` and `…_finalize`.

### Turn (`internal/turn.ts`)

`new TurnRun({ turnId, context, speak, onSpeech, onSettled })`, then `start()`. `BrainAdapter` owns the list of running
turns, the watermark and the ids of speech; `TurnRun` owns one `AbortController` and one generator.

- `onSpeech(speech)` is synchronous and throws `WireError` for speech in the wrong place. The turn then calls `return()`.
- `onSettled` comes once: `done`, `failed` with the error, or `cut`. For `done` and `failed` the adapter ends the open
  speech; for `cut` it does not, because Voqalize closes it.
- `cut()` does everything in one step and does not wait. `start()` resolves when the generator has finished.
- `signal` aborts at the end of the turn too, after the generator's `finally`, so that listeners go. It is an `AbortSignal`
  of Node with guarded listeners (`internal/guarded-signal.ts`): one that throws is logged and does not end the process.
- A stimulus counts from its arrival: the adapter calls `SessionCore.beganTurn(turnId)` in `handleFrame`.

`raceAbort(signal, work)` is `Turn.race` and the wait inside `configure` and `cancelSpeech`. `abortError(message)` makes the
error that every cut wait rejects with; its `name` is `AbortError`.

### Context (`internal/context.ts`)

Done by the lead: one storage per process, under `Symbol.for('voqalize.call-context.1')`, also when two copies of the
package are loaded.

`runInCall(context, fn)` around **every** call into customer code, `next()` and `return()` included. `currentCall()` gives
`{ sessionId, agentId, turnId, turn }` or null. `sendRtvi`, `dispatch` and `reportStep` take the turn from it, the logger
the ids, and in phase 2 `VoiceCore` the turn's signal. The adapter sets it, never the session.

### Session core (`internal/session-core.ts`)

`SessionCore` implements the public `Session`. Its second half is for `BrainAdapter` only:

| Call | When |
|---|---|
| `nextSpeechId()` | a `SpeechStart` was accepted. From 1 up. The adapter writes it on the yielded object |
| the constructor | throws a `TypeError` when `init` is not an object: see below |
| `isClosed(id)` | before each chunk and end: drop it when true |
| `withholdEnd(id)` | the brain ended a speech that it had cancelled. If the cancel times out, the end is sent after all |
| `settleUnit(fin)` | a `FinalizeFrame` came, before `onFinalize`: that callback may cancel the same speech |
| `settleResponse(frame)` | through the adapter. An answer that nobody waits for is ignored |
| `discardPending()` | the session closes: every wait rejects with an `AbortError` |
| `disconnected()` | the connection is gone: a request from now on fails at once, and one that waits fails now. `serve` calls it at the drop, long before the sessions end |

**An `init` that is not an object.** Run on 0.18.0 with `[1]`, `null`, `5`, `"x"` and `true`: `dict(init)` raises in the
adapter, the runner logs `adapter.handle_frame failed` at ERROR and goes on. There is no session: no callback of the brain
ever runs, `onSessionEnd` neither, and every later frame but a closing one is ignored. The peer is sent nothing, no error
and no end; the socket stays open until the peer closes it, and `run_session` then returns without an error. **Node closes the
call at once** (the owner's decision): the error is marked by `refusedInit()`, `SessionRunner` logs why, sends a fatal `ErrorFrame`
and an `EndFrame`, and closes as after an `EndFrame`. The same for an `init` that the codec cannot read. `""` is an empty
object, as in Python. **Every list is refused**, also `[]` and `[["a", 1]]`, which Python's `dict()` takes by accident (the
owner's decision 3). Turns adds frames cases: one that both refuse, and one for the lists, pinned.

`bindSession(brain, session)` puts the session on the brain before `onSessionStart`. The adapter calls it.

`configure` checks in Python's order: the values (`ConfigError`), what this Voqalize can do (`Unsupported`), then it sends.
The checks go in `internal/config-rules.ts` as `checkConfig(config: Config): void`. Python makes them in the constructors
of its config classes; Node's are plain objects, so the tests of those constructors become tests of `checkConfig`.

### Signing in to the relay (`hosting/serve.ts`)

`serve` takes exactly one of `apiKey` and `authorizationProvider`, as `CortexAgent` does. The compiler checks it; for
JavaScript callers `serveWith` rejects with a `RangeError` before it connects. `apiKey` is sent as `Bearer <key>`. The
provider gives the **whole** header, is called without arguments and synchronously, once before **every** attempt to
connect, through `WireConfig.headersProvider`. What it throws is not an attempt that failed, so nothing is tried again: on
the first connection `serve` rejects with it; on a later one Python logs `wire.recv failed; stopping` and `serve` returns.

### Schemas (`schema.ts`, `actions.ts`, `app-events.ts`)

- Only Standard Schema and Standard JSON Schema are used. No file in `src/` imports a schema library.
- An action sends every declared field, null for one left out, at every depth. The field list comes from the schema's JSON
  Schema, in its order. A field that the schema does not have is refused, and so are `Map`, `Set`, `bigint`, functions and
  numbers that are not finite.
- `AppEvents.parse` refuses an event with unknown top-level fields itself, by the same field list, as Python does: a plain
  `z.object` is enough. Deeper unknown fields are the schema's business. It never throws. It logs the field's path and
  the SDK's own reason, and at no level a value, nor what the schema library says, which may quote one. A whole number
  beyond 2^53 is refused at every depth, also in a field that takes anything or text as well; only a field for decimals and
  nothing else takes one, and rounds it as Python does. `NaN` and the infinities are refused in a field that has a type.
- A schema whose `validate` returns a promise is refused with a `TypeError`, by `defineAction` when called and by `parse`
  with a logged line.

### Logging (`internal/logger.ts`)

Writing a line never throws, whatever was thrown: most lines are written in a `catch`, where one more error would be
unhandled and end every call. Text of what somebody threw comes from `internal/safe-text.ts` only (`errorMessage`, `isA`,
`attempt`), never from `String(error)` or `error.message` in a template. A standard error that is closed loses the line.

`log.debug/info/warning/error(message, error?)`. It works now and is a start; `setLogSink` captures lines in a test. What a
caller said, the arguments of a tool and the values of an event go to `debug` only.

## What null, undefined and empty mean

| Where | null | undefined | empty |
|---|---|---|---|
| What the SDK hands over (`RTVIMessage.id`, `Session.agentId`) | there is none | never | is a value |
| Options (`?: T \| undefined`) | only where the type says so, and then it means "none" | the default | is a value |
| `Config` | the setting is left alone | the same | `''` and `[]` as in Python: checked, not skipped |
| Frames | the field was not on the wire | never | is a value |
| `greet` | says nothing | the same | the same |
| `cancelSpeech(null)` | the `SpeechStart` was never yielded: a `RangeError` | not allowed by the type | |
| `sendRtvi(type, data)` | sends null | sends null | is sent |
| `end(reason)` | not allowed by the type | `'agent_ended'` | for the log only |
| Lookups (`get`, `byVerb`, `unit`) | | not there | |

## Python's tests, by file

All paths are under `sdk/python/tests/`. Every file has one owner. Helper files (`conftest.py`, `__init__.py`) go with
their folder. The `e2e_cortex` tests need Hosting's port of `fakes/cortex.py`: write that first.

| Builder | Files |
|---|---|
| **Wire and token** | `wire/test_catalog_matches_proto.py` (the names are deprecated and left out: keep the checks that every proto number decodes to its id), `wire/test_dispatch_completeness.py`, `wire/test_malformed_bytes.py`, `wire/test_opaque_json_roundtrip.py`, `wire/test_rtvi_tunnel.py`, `wire/test_serialize_roundtrip.py`, `wire/test_unknown_frame_raises.py`; from `direct/test_run_session_handoff.py` the two `kid`/`key_id` tests and from `direct/test_direct_end_to_end.py` `embedded_voqalize_keys_present_and_valid` |
| **Turns** | `unit/test_engine.py`, `unit/test_brain.py`, `direct/test_cancel_speech.py` |
| **Session** | `unit/test_actions.py`, `unit/test_app_events.py`, `unit/test_cli.py`, `unit/screen/{actions,other,shapes}.py` (its fixtures), `wire/test_config_pairing.py`, `wire/test_string_config.py`, `wire/test_stt_patience.py`, `direct/test_configure.py`, `direct/test_stt_model.py`, `direct/test_session_end.py`, `direct/test_session_logging.py`; from `unit/test_turn_steps.py` the four `report_step` tests |
| **Hosting** | `direct/test_run_session_handoff.py` and `direct/test_direct_end_to_end.py` (the rest), `wire/test_wire_auth_rejected.py`, `wire/test_wire_framing.py`, `wire/test_wire_reconnect.py`, `cortex/test_agent_endframe_teardown.py`, `cortex/test_agent_factory_crash_surfaces.py`, `cortex/test_agent_interruption_preempts_worker.py`, `cortex/test_agent_outbound_drop.py`, `cortex/test_agent_permanent_close_raises.py`, `cortex/test_agent_priority_lane.py`, `cortex/test_agent_reconnect_clears_queue.py`, `cortex/test_agent_serial_dispatch.py`, `cortex/test_agent_session_isolation.py`, `cortex/test_agent_slow_handler_isolation.py`, `fakes/cortex.py` |
| **Reference brain** | `e2e_cortex/test_e2e_agent_leg_reconnect.py`, `e2e_cortex/test_e2e_interruption_cancels_in_flight.py`, `e2e_cortex/test_e2e_pygato_leg_reconnect.py`, `e2e_cortex/test_e2e_round_trip_every_frame.py`, `e2e_cortex/test_e2e_serial_guarantee.py`, `e2e_cortex/test_e2e_session_action.py`, `e2e_cortex/test_e2e_start_frame_lifecycle.py` |

`the_public_surface_is_deliberate` in `unit/test_brain.py` is what layer 1 checks: it needs no port. The two `brain_server`
tests in `direct/test_direct_end_to_end.py` wait for the kit (phase 3).

Phase 2:

| Builder | Files |
|---|---|
| Text rules | `unit/stage/test_labels.py`, `unit/stage/test_promises.py`, `unit/test_gemini_leaked_call.py` (the guard's own rules) |
| Bench | `contract/engines.py`, `contract/test_brain_contract.py` |
| Stage spec | `unit/stage/test_spec.py`, `unit/stage/test_moves.py`, `unit/stage/test_kits.py`, `unit/stage/test_check.py` |
| Cue parser | `unit/stage/test_cues.py` |
| Voice core | `unit/test_voice_core.py`, `unit/test_portable_tools.py`, `unit/test_flat_parameters.py`, `unit/test_turn_steps.py` (the rest) |
| Stage director | `unit/stage/test_director.py`, `unit/stage/test_director_live.py`, `unit/stage/test_landing.py`, `unit/stage/test_react.py`, `unit/stage/test_state.py`, `unit/stage/test_example.py` |
| Gemini | `unit/test_gemini_turn.py`, `unit/test_gemini_heard_truth.py`, `unit/test_gemini_thinking.py`, `unit/test_gemini_leaked_call.py` (whole turns) |
| OpenAI | `unit/test_openai_brain.py` |

Phase 3: `conformance/test_conformance_suite.py`, for the kit builder.

Left out with their subject: `unit/test_litellm_brain.py` (LiteLLM is a Python library),
`unit/test_gemini_interactions_turn.py` and `unit/test_gemini_interactions_heard_truth.py` (the Interactions brain is not
offered in Node).

## Traps, by owner

Issue numbers are Python's. Node does the right thing from the start; the bench pins the difference.

**Wire and token**: the lossless reading of `init`; `NaN` in JSON text; numbers above 2^53 (`initJson` keeps the text);
map order by UTF-8 bytes; the deprecated enum fields of voice and language must still be read; the token's times come from
`clock.wall()`; `JSON.stringify` writes no spaces, which is an approved difference.

**Turns**
- Issue 306: `runSession` returns only after `onSessionEnd` has finished, or after the 5 s limit. New bench case.
- Issue 307: `generated` counts only the chunks for which `Emitter.send` returned true. New bench case.
- Closing waits 5 s for callbacks that still run, logs the stuck one, then calls `onSessionEnd`, for 5 s at most.
- A cut turn is not waited for (approved). Its late actions go through (approved); a turn that has not returned 2 s after
  its cut is logged once.
- `return()` on a generator that waits does not stop it: it runs on to its next `yield`. Look at `cut` after every step.
- `return()` before the first `next()` never runs the body. A turn that is dead when it is due must not start.
- Greeting, turns and app messages start in arrival order, when the feeder is about to wait. The greeting is one burst:
  start, chunk and end with nothing in between, and none of it if an interruption already covers its turn.
- A `UserMessageFrame` and an `EndFrame` that arrive together: the brain is never asked.
- An emoji split over two chunks (`SurrogateHold`, finished): hold the first half for the next chunk, and send what `flush()`
  gives as a last chunk before the `SpeechEndFrame`, also when the SDK ends the speech itself. A cut turn does not flush.
  `generated` takes what `push` and `flush` return, not what the brain yielded.
- A callback that throws at once, one that rejects later and a `finally` that throws are three cases. Test each.
- `onUserMessage` may return a promise that yields nothing: wait for it as for a turn.

**Session**
- Every promise handed out has a catch on it, so that a forgotten `await` cannot end the process. Its failure is logged.
- `cancelSpeech` twice for one speech is one request and one shared wait. After a timeout it may be asked again.
- Durations are rounded before they reach a whole-number field: `performance.now()` gives fractions.
- `op` and the words in error messages are Python's (`cancel_speech`, `session.can_*`): the bench compares them.
- Class names are never wire names: a bundler changes them. Error classes set `name` themselves.
- `voqalize types` imports the customer's module: it must work for `.ts` files, and print the same text every time.

**Hosting**
- A message that arrives before a listener is attached is lost, and the first is `SessionStart`: attach before any `await`.
- `ws` neither pings nor limits a message by itself: ping every 20 s with a 20 s timeout on the outbound side, `maxPayload`
  1 MiB, `perMessageDeflate: false`.
- Refuse a call by accepting it and closing with 4000; 1008 without a `session_id`; 1000 at the end.
- 401, 403 and 4000 are final (`AuthRejected`, `PermanentClose`). The rest connects again from 0.1 s, doubling to 60 s,
  10% jitter, starting over after each success. A session never survives a reconnect.
- A peer that stops reading must not hold a session open: `terminate()`.
- `expectAgent` is required by the types; plain JavaScript callers get a `TypeError`. Behind `serve` there is no token and
  `agentId` is null.
- `attach` with `signal` (the owner's decision 1): on abort it takes no new call, and closes every running one as `serve` does,
  with `onSessionEnd` finished before the socket closes. Remove the upgrade listener. An aborted signal at the start attaches
  nothing.
- `attach` leaves an upgrade on another path alone. A path nobody answers must not hold its socket open: decide it with a
  test on `node:http`, where an upgrade with a listener is no longer closed for you.

**Reference brain**: its waits (50 ms and 500 ms) come from the turn's own timers in customer code, so `turn.race` around
them; its texts are Python's, character for character. `ConformanceBrain` is needed in phase 1 for layer 7, although the
map gives the kit phase 3.

## The bench in phase 1

`parity/runners/scripted/sdk.ts` gives the runners the SDK in `src/`. Until the bodies are there, `wire.ts` and
`frames.ts` run and record failures. Remove a layer's `pending` in `parity/differs.yaml` when its results are the same.

## Open questions

| Question | Proposal |
|---|---|
| A tool or an action from a plain JSON Schema, without a schema library | not now. A small helper `jsonSchema()` can come later without a change to anything |
| The message of `Unsupported` names `session.can_*`, which Node writes `session.canCancelSpeech` | keep Python's words: the bench compares them, and the class comment gives the Node names |
| `@google/genai` uses two names of the browser's types that Node's types lack | `src/gemini/dom-globals.d.ts` declares them for our compiler only. A customer without the `DOM` library needs `skipLibCheck`, as with that package alone: say so in the docs |
| Kits are JSON files, which `tsc` does not copy | `KITS_DIR` points into the package's `src/`, which is published. No build step |
