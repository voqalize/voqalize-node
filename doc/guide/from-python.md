# Coming from Python

This SDK behaves as `voqalize-agent-sdk` 0.19.0 does, and a bench compares the two. The names are Python's, with callbacks and methods in
camelCase. What goes over the wire keeps its name: actions, events, `init`, and their fields.

| Python | Node |
|---|---|
| `class MyBrain(Brain)` | `class MyBrain extends Brain` |
| `serve(MyBrain, …)`, `run_session(…, brain=MyBrain)` | `serve(() => new MyBrain(), …)`: always a function that makes a new one |
| `yield SpeechStart()` | `yield new SpeechStart()` |
| `async def on_user_message(self, session, msg)` | `async *onUserMessage(session, msg, turn)` |
| `class ShowRooms(Action)` | `const ShowRooms = defineAction('show_rooms', schema)` |
| `class RoomOpened(AppEvent)`, `match EVENTS.parse(msg)` | `defineEvent('room_opened', schema)`, `switch (EVENTS.parse(msg)?.event)` |
| a tool is a method with a docstring | `tool({ name, description, input, run })` |
| `@needs_result_now` | `needsResultNow: true` |
| `GeminiBrain(client=…, system_instruction=…)` | `new GeminiBrain({ client, systemInstruction })` |
| `Config(tts=TtsConfig(voice=…))` | `{ tts: { voice } }`, checked in `configure()` |
| `idle.idle_ms`, `fin.speech_id` | `idle.idleMs`, `fin.speechId` |
| `Error` | `ErrorSignal`, since JavaScript has an `Error` |
| `ValueError` | `RangeError` or `TypeError` |
| `run_session` behind FastAPI | `attach(server, …)` |
| `LiteLLMBrain` | none: extend `VoiceCore` |

## What behaves differently

- **An interruption does not stop your code.** Python stops it at its next `await`. Here speech stops at once and `turn.signal` aborts, and your code goes
  on until it looks at the signal. See [Interruptions](brain.md#interruptions).
- **The cleanup of an interrupted turn is not waited for.** It may overlap the next turn.
- **Closing a call waits 5 seconds** for callbacks that still run, logs which one is stuck, and goes on.
- **Schemas are strict.** `"5"` is no number, unless your schema says so.
- **Whole numbers above 2^53 are rounded.** Send long ids as text. `session.initJson` has the original text of `init`.
- **`expectAgent` is required** wherever a token is checked.
- **What people say is logged at `DEBUG` only**, in Stage as well.
- **A tool's result has limits**: [What a tool may return](models-and-tools.md#what-a-tool-may-return).

Some faults of Python are repaired here. All differences, with their reasons, are in
[`doc/progress.md`](../progress.md) and [`parity/differs.yaml`](../../parity/differs.yaml).
