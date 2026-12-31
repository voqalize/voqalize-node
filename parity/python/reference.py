"""What the kit's reference brain does, one callback at a time.

    python python/reference.py        # writes generated/conformance/reference.json

Every command of its grammar, app messages of every shape and what it records, driven with
a small fake session. test/conformance/reference.test.ts gives Node's brain the same and
compares. Its pauses are written down, not waited for.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any
from unittest import mock

from voqalize.conformance import ConformanceBrain, reference
from voqalize.sdk import (
    Finalize,
    RTVIMessage,
    RTVIType,
    SpeechChunk,
    SpeechStart,
    UserIdle,
    UserMessage,
)

OUT = Path(__file__).resolve().parents[1] / "generated" / "conformance" / "reference.json"

SAID = [
    *("say banana", "say ", "say", "Say banana", "say  two", "say नमस्ते 🙂"),
    *("two", "two ", "count slowly", "count slowly please"),
    *("tell me beanstalk", "tell me ", "tell me"),
    *("cancel after secret", "cancel after ", "wait then ok", "wait then "),
    *("raise", "raise it", "speak then raise ok", "speak then raise "),
    *("do open_panel", "do ", "do", "", "hello there"),
]
DUMP = reference.CONFORMANCE_DUMP_EVENT
CLIENT = "client-message"
APP: list[tuple[str, Any]] = [
    *((CLIENT, {"t": "tap", "d": d}) for d in ({"row": 1}, [1], "x", 5, True, 0.5)),
    *((CLIENT, {"t": "tap", "d": d}) for d in (None, {}, [], "", 0, 0.0, False)),
    *((CLIENT, data) for data in ({"t": "tap"}, {"d": 1}, {}, {"t": None}, {"t": 7})),
    *((CLIENT, data) for data in ([], [{"t": "tap"}], "tap", None, 5)),
    ("ui-event", {"t": "tap", "d": {}}),
    ("send-text", {"t": DUMP}),
    (CLIENT, {"t": DUMP, "d": {"ignored": True}}),
]
HEARD = [("hello", "hello"), ("", "never heard"), (" ", "blank is something"), ("he", "hello")]


def copy(action: Any) -> Any:
    """An action's payload, as it is now: a list in it may grow later."""
    return json.loads(json.dumps(action.to_payload()))


class FakeSession:
    """Writes down what the brain asks of its call."""

    def __init__(self, log: list[Any]) -> None:
        self.log = log

    def dispatch(self, action: Any) -> None:
        self.log.append(["dispatch", action.__voqal_action__, copy(action)])

    async def cancel_speech(self, speech_id: int) -> Finalize:
        self.log.append(["cancel_speech", speech_id])
        return Finalize(speech_id=speech_id, heard="Here ", generated="Here is a hint: ")


async def speech(events: Any, log: list[Any]) -> None:
    """Runs one speaking callback to its end."""

    async def pause(seconds: float) -> None:
        log.append(["pause", round(seconds * 1000)])

    ids = 0
    with mock.patch.object(asyncio, "sleep", pause):
        try:
            async for event in events:
                if isinstance(event, SpeechStart):
                    ids += 1
                    object.__setattr__(event, "speech_id", ids)  # as the SDK does
                    log.append(["start"])
                elif isinstance(event, SpeechChunk):
                    log.append(["chunk", event.text])
                else:
                    log.append(["end"])
        except reference.ReferenceBrainFault as fault:
            log.append(["raise", type(fault).__name__, str(fault)])


async def main() -> None:
    said, idle, app, heard = [], [], [], []
    for text in SAID:
        log: list[Any] = []
        brain = ConformanceBrain()
        message = UserMessage(text=text, language="")
        await speech(brain.on_user_message(FakeSession(log), message), log)
        said.append({"text": text, "log": log, "state": reference.conformance_state(brain)})
    for level in (1, 2, 12):
        log = []
        event = UserIdle(level=level, idle_ms=1500)
        await speech(ConformanceBrain().on_user_idle(FakeSession(log), event), log)
        idle.append({"level": level, "log": log})
    brain, log = ConformanceBrain(), []
    for kind, data in APP:
        await brain.on_rtvi(FakeSession(log), RTVIMessage(type=RTVIType(kind), data=data, id=None))
        app.append({"type": kind, "data": data})
    for words, generated in HEARD:
        fin = Finalize(speech_id=1, heard=words, generated=generated)
        await brain.on_finalize(FakeSession(log), fin)
        heard.append({"heard": words, "generated": generated})
    after = {"log": log, "state": reference.conformance_state(brain)}
    result = {
        "greeting": await ConformanceBrain().greet(FakeSession([])),
        "said": said,
        "idle": idle,
        "app": {"messages": app, "heard": heard, **after},
        "open_panel": copy(reference.OpenPanel(foo="x")),
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(result, ensure_ascii=False, indent=1) + "\n")


if __name__ == "__main__":
    asyncio.run(main())
