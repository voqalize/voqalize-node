"""Write openai_requests.json: the requests and the events of Python's OpenAIBrain.

    .venv/bin/python -I python/openai_requests.py

For test/unit/openai-requests.test.ts, which has a twin of the brain here.

- `runs`: a brain on the real openai package, over a transport that answers in place of the network. Each has the
  options of the brain, its steps, the events that answer each request, the bodies that the package sent, and the
  errors that came out of the turns. (After voqalize-go, openai/testdata/python_requests.py.)
- `events`: one event of the API, and what the brain reads in it: its chunks, or its error.
"""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Literal

ROOT = Path(__file__).resolve().parents[1]  # parity/
sys.path.insert(0, str(ROOT / "python"))

import httpx2
from openai import AsyncOpenAI
from openai._models import construct_type
from openai.types.responses import ResponseStreamEvent
from pydantic import BaseModel

from cases_runner import quiet, source
from voqalize.sdk import Finalize, UserMessage
from voqalize.sdk._portable import Request
from voqalize.sdk.openai import OpenAIBrain
from voqalize.sdk.voice import ToolChoice, needs_result_now

OUT = ROOT / "generated" / "openai_requests.json"

# ─── The stream, as the API sends it ─────────────────────────────────────────


def say(text: str, kind: str = "output_text") -> dict[str, Any]:
    at = {"item_id": "msg_1", "output_index": 0, "content_index": 0}
    return {"type": f"response.{kind}.delta", **at, "delta": text}


def phased(index: int, phase: str | None, *pieces: str) -> list[dict[str, Any]]:
    """One message of a response, under its phase."""
    message = {"type": "message", "id": f"msg_{index}", "role": "assistant", "phase": phase}
    opened = {**message, "status": "in_progress", "content": []}
    return [
        {"type": "response.output_item.added", "output_index": index, "item": opened},
        *({**say(text), "output_index": index} for text in pieces),
    ]


def refuse(text: str) -> dict[str, Any]:
    return say(text, "refusal")


def item(**fields: Any) -> dict[str, Any]:
    return {"type": "response.output_item.done", "output_index": 0, "item": fields}


def call(name: str, arguments: str = "{}", call_id: str = "c1") -> dict[str, Any]:
    more = {"call_id": call_id, "name": name, "arguments": arguments, "status": "completed"}
    return item(type="function_call", id="fc_1", **more)


SUMMARY = {"type": "summary_text", "text": "Thinking.", "annotations": None}


def thought(rid: str = "rs_1") -> dict[str, Any]:
    return item(
        type="reasoning",
        status="completed",
        encrypted_content="opaque",
        summary=[SUMMARY],
        id=rid,
        content=None,
        extra={"kept": None},
    )


def done(**usage: Any) -> dict[str, Any]:
    response = {"id": "resp_1", "object": "response", "status": "completed", "output": []}
    return {"type": "response.completed", "response": {**response, "usage": usage or None}}


# ─── The brain ───────────────────────────────────────────────────────────────


class Section(BaseModel):
    """Which section to open."""

    section: Literal["pricing", "security"]


class Guide(OpenAIBrain):
    def __init__(self, client: Any, **kwargs: Any) -> None:
        super().__init__(client=client, system_instruction="be brief", model="a-model", **kwargs)

    @property
    def tools(self) -> list[Any]:
        return [self.open_section, self.where, self.label]

    async def open_section(self, args: Section) -> str:
        """Open a section."""
        return "ok"

    @needs_result_now
    async def where(self) -> str:
        """Where they are."""
        return "on pricing"

    async def label(self) -> str:
        """A label to read."""
        return 'Café <b> & "q" \u2028 ☕ \\u2028'


class Bare(Guide):
    @property
    def tools(self) -> list[Any]:
        return []


BRAINS = {"Guide": Guide, "Bare": Bare}


class Session:
    can_report_steps = False


# ─── The runs ────────────────────────────────────────────────────────────────

HI = [say("Hi."), done()]
OK = [say("Ok."), done()]
THREE = [say("One. "), say("Two. "), say("Three."), done()]
OPEN = call("open_section", '{"section": "pricing"}')
HELLO = {"user": "hello"}


def heard(text: str) -> dict[str, Any]:
    return {"finalize": text}


# By name: the brain's options, its steps, and the events that answer each request.
RUNS: dict[str, tuple[dict[str, Any], list[Any], list[list[dict[str, Any]]]]] = {
    "phases_go_back": (
        {},
        [HELLO, HELLO, HELLO],
        [
            [*phased(0, "commentary", "Let me ", "look."), OPEN, done()],
            [*phased(0, "commentary", "Here."), *phased(1, "final_answer", "Here."), done()],
            OK,
        ],
    ),
    "two_answers": (
        {},
        [HELLO, HELLO],
        [[*phased(0, "final_answer", "One."), *phased(1, None, "Two."), done()], OK],
    ),
    "an_answer_after_a_call": (
        {},
        [HELLO, HELLO],
        [
            [
                thought(),
                *phased(1, "commentary", "Ten."),
                OPEN,
                *phased(3, "final_answer", "Ten."),
                done(),
            ],
            OK,
        ],
    ),
    "reasoning_low": ({"reasoning": "low"}, [HELLO], [HI]),
    "reasoning_empty": ({"reasoning": ""}, [HELLO], [HI]),
    "no_reasoning": ({}, [HELLO], [HI]),
    "options": (
        {"options": {"prompt_cache_key": "a-key", "service_tier": "priority"}},
        [HELLO],
        [HI],
    ),
    # Which of two wins: an option, or what the brain sets.
    "options_over_settings": (
        {
            "options": {
                "model": "another-model",
                "store": True,
                "instructions": "be long",
                "tools": [],
                "tool_choice": "required",
                "reasoning": {"effort": "high", "summary": "auto"},
                "include": ["message.output_text.logprobs"],
            },
            "reasoning": "low",
        },
        [HELLO],
        [HI],
    ),
    "options_without_tools": (
        {"brain": "Bare", "options": {"tools": [{"type": "web_search"}], "tool_choice": "auto"}},
        [HELLO],
        [HI],
    ),
    "no_tools": ({"brain": "Bare"}, [HELLO, {"respond_with": "none"}], [HI, HI]),
    "tool_choice": (
        {},
        [{"respond_with": "none"}, {"respond_with": "open_section"}],
        [OK, [OPEN, done()]],
    ),
    "answer_now": ({"max_tool_hops": 1}, [HELLO], [[call("where"), done()], OK]),
    "prompt_changed": ({}, [HELLO, {"system": "be very brief"}, {"user": "again"}], [HI, OK]),
    "result_filed": (
        {},
        [HELLO, heard("Opening it now."), {"user": "and?"}],
        [[say("Opening "), say("it now."), OPEN, done()], OK],
    ),
    "context_back_in": (
        {"reasoning": "medium"},
        [HELLO, heard("Opening it."), {"user": "thanks"}],
        [[thought(), say("Opening it."), OPEN, done()], OK],
    ),
    "heard_nothing": ({}, [HELLO, heard(""), {"user": "again"}], [[thought(), *THREE], OK]),
    "heard_prefix": ({}, [HELLO, heard("One. Tw"), {"user": "again"}], [THREE, OK]),
    "reasoning_last": (
        {},
        [HELLO, heard("One."), {"user": "again"}],
        [[thought("rs_1"), say("One."), thought("rs_2"), thought("rs_3"), done()], OK],
    ),
    "reasoning_between_calls": (
        {},
        [HELLO, {"user": "again"}],
        [
            [
                thought("rs_1"),
                thought("rs_2"),
                OPEN,
                thought("rs_3"),
                call("label", "", "c2"),
                done(),
            ],
            OK,
        ],
    ),
    "awaited_tool": ({}, [HELLO], [[call("where"), done()], [say("You are on pricing."), done()]]),
    "bad_arguments": (
        {},
        [HELLO, {"user": "well?"}, {"user": "and?"}],
        [
            [call("open_section", "[1, 2]", "c2"), done()],
            [call("open_section", '{"section": \n "pri', "c3"), done()],
            [say("Sorry."), done()],
        ],
    ),
    "unknown_tool": ({}, [HELLO, {"user": "well?"}], [[call("it's"), done()], OK]),
    "refusal": (
        {},
        [HELLO, heard("I can't help with that."), {"user": "ok"}],
        [[refuse("I can't help "), refuse("with that."), done()], OK],
    ),
    "result_encoding": ({}, [HELLO, {"user": "again"}], [[call("label", "", "c9"), done()], OK]),
    "text_runs": (
        {},
        [HELLO, heard("First. Second."), {"user": "next"}],
        [[say("First. "), OPEN, say("Sec"), say("ond."), done()], OK],
    ),
    # One call has neither an id, a name nor arguments, and the stream has no end.
    "a_call_with_nothing_in_it": (
        {},
        [HELLO, {"user": "again"}],
        [[item(type="function_call")], OK],
    ),
    "failed": (
        {},
        [HELLO, {"user": "again"}],
        [
            [
                say("Let me "),
                {
                    "type": "response.failed",
                    "response": {"error": {"code": "server_error", "message": "down"}},
                },
            ],
            OK,
        ],
    ),
    "error_event": (
        {},
        [HELLO, {"user": "again"}],
        [
            [
                {
                    "type": "error",
                    "code": "rate_limit_exceeded",
                    "message": "Slow — please",
                    "param": None,
                }
            ],
            OK,
        ],
    ),
}


async def run(
    name: str, options: dict[str, Any], steps: list[Any], script: list[list[dict[str, Any]]]
) -> dict[str, Any]:
    pending = list(script)
    bodies: list[Any] = []

    async def answer(request: httpx2.Request) -> httpx2.Response:
        bodies.append(json.loads(await request.aread()))
        text = "".join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in pending.pop(0))
        return httpx2.Response(200, headers={"content-type": "text/event-stream"}, text=text)

    http = httpx2.AsyncClient(transport=httpx2.MockTransport(answer))
    client = AsyncOpenAI(api_key="test-key", base_url="http://test/v1", http_client=http)
    given = dict(options)
    brain = BRAINS[given.pop("brain", "Guide")](client, **given)
    session: Any = Session()
    errors: list[str | None] = []
    for step in steps:
        error = None
        try:
            match step:
                case {"user": text}:
                    async for _ in brain.on_user_message(session, UserMessage(text)):
                        pass
                case {"respond_with": choice}:
                    tools = ToolChoice.NONE if choice == "none" else ToolChoice.only(choice)
                    async for _ in brain.respond_with(session, tools=tools):
                        pass
                case {"finalize": text}:
                    await brain.on_finalize(session, Finalize(1, text, text))
                case {"system": text}:
                    brain.system_instruction = text
                case _:
                    raise SystemExit(f"{name}: no such step: {step}")
        except RuntimeError as failure:
            error = str(failure)
        errors.append(error)
    if pending:
        raise SystemExit(f"{name}: {len(pending)} answers are left")
    return {
        "name": name,
        "options": options,
        "steps": steps,
        "script": script,
        "bodies": bodies,
        "errors": errors,
    }


# ─── One event ───────────────────────────────────────────────────────────────


def failed(error: Any) -> dict[str, Any]:
    return {"type": "response.failed", "response": {"id": "r", "error": error}}


MISALIGNED = {"error_type": "other", "steer": {"message": "m"}, "more": True}
DETAILS = {"input_tokens_details": {"cached_tokens": 4096, "cache_write_tokens": 900}}
EVENTS: list[dict[str, Any]] = [
    say("Hi"),
    say(""),
    {"type": "response.output_text.delta"},
    refuse("No."),
    refuse(""),
    {"type": "response.created", "response": {"id": "r"}},
    {"type": "response.brand_new", "delta": "x"},
    {"type": "response.output_text.done", "text": "Hi"},
    {"type": "response.function_call_arguments.delta", "delta": "{"},
    {"type": "response.output_item.added", "item": {"type": "function_call", "name": "early"}},
    phased(0, "commentary")[0],
    item(type="message", id="m", content=[{"type": "output_text", "text": "Hi"}]),
    item(type="web_search_call", id="w"),
    call("where", '{"a": 1}'),
    item(type="function_call", call_id="c", name="n"),
    item(type="function_call"),
    thought(),
    item(type="reasoning"),
    item(type="reasoning", id="r", summary=[], encrypted_content="", other=None),
    item(type="reasoning", id="r", content=[{"type": "reasoning_text", "text": "q", "n": None}]),
    done(),
    done(
        input_tokens=5000,
        output_tokens=60,
        output_tokens_details={"reasoning_tokens": 20},
        **DETAILS,
    ),
    done(input_tokens=3),
    done(input_tokens=0, output_tokens=0, output_tokens_details={"reasoning_tokens": 0}),
    done(input_tokens=3, output_tokens=5, output_tokens_details=None, input_tokens_details=None),
    done(total_tokens=3),
    {"type": "response.completed", "response": {"id": "r"}},
    {"type": "response.incomplete", "response": {"id": "r", "usage": {"input_tokens": 1}}},
    failed({"code": "server_error", "message": "It's down"}),
    failed(None),
    failed({"message": "x", "extra": [1, None, {"a": "b"}], "misalignment": MISALIGNED}),
    {"type": "error", "message": "slow", "code": None, "param": None},
    {"type": "error"},
]


async def read(event: dict[str, Any]) -> dict[str, Any]:
    class Responses:
        async def create(self, **_: Any) -> Any:
            async def stream() -> Any:
                yield construct_type(type_=ResponseStreamEvent, value=event)

            return stream()

    client: Any = SimpleNamespace(responses=Responses())
    brain = Bare(client)
    chunks: list[Any] = []
    try:
        async for chunk in brain._model_stream([], Request([], ToolChoice.AUTO)):
            usage = None if chunk.usage is None else vars(chunk.usage)
            parts = [{"kind": p.kind, "raw": p.raw, "text": p.text} for p in chunk.parts]
            chunks.append({"parts": parts, "finished": chunk.finished, "usage": usage})
    except RuntimeError as failure:
        return {"event": event, "error": str(failure)}
    return {"event": event, "chunks": chunks}


async def main() -> int:
    quiet()
    doc = {
        "source": source(),
        "runs": [await run(name, *each) for name, each in RUNS.items()],
        "events": [await read(event) for event in EVENTS],
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(doc, indent=2, ensure_ascii=False) + "\n")
    print(f"wrote {OUT.relative_to(ROOT)}: {len(RUNS)} runs, {len(EVENTS)} events")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
