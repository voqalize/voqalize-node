"""Write gemini_requests.json: the requests and the tool answers of Python's GeminiBrain.

    .venv/bin/python -I python/gemini_requests.py

For test/unit/gemini-requests.test.ts, which has a twin of every tool here.

The keys keep their order: the texts show it.

- `requests`: by name, the body that the real google-genai package sends for a
  conversation with every kind of part and one setting of the tools, over a
  transport that answers in place of the network. (After voqalize-go,
  gemini/testdata/requests/probe.py.)
- `answers`: what the brain answers a call with, by the tool and the arguments
  the model sent. The model reads these texts, errors included.
- `refused`: the message of `append_to_context`, by the role.
"""

from __future__ import annotations

import asyncio
import json
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any, Literal

ROOT = Path(__file__).resolve().parents[1]  # parity/
sys.path.insert(0, str(ROOT / "python"))

import httpx
from google import genai
from google.genai import types
from pydantic import BaseModel, Field

from cases_runner import quiet, source
from voqalize.sdk.actions import Action
from voqalize.sdk.gemini import GeminiBrain, needs_result_now
from voqalize.sdk.voice import ToolChoice

OUT = ROOT / "generated" / "gemini_requests.json"


class Section(Action):
    """Which part of the screen to show."""

    name: Literal["glucose", "meals"] = Field(description="Section to show.")


class Row(BaseModel):
    name: str


class Pick(BaseModel):
    """A plain model: extra keys allowed, a nested model, an optional choice."""

    which: Literal["glucose", "meals"] | None = None
    rows: list[Row] = []
    order: list[Literal["glucose", "meals"]]


class Query(Action):
    q: str
    n: int = 0
    tags: list[str] = []
    note: str | None = None


class Tree(BaseModel):
    """An input that contains itself."""

    name: str
    children: list[Tree] = []


class Nothing(BaseModel):
    """An input without fields."""


class Probe(GeminiBrain):
    @property
    def tools(self) -> list[Any]:
        return [self.show, self.ping, self.lookup, self.search, self.pick, self.plant, self.nothing]

    async def show(self, args: Section) -> str:
        """Put a section of the screen in front of the caller."""
        return "shown"

    async def ping(self) -> str:
        """Say hello to nothing in particular."""
        return "pong"

    @needs_result_now
    async def lookup(self) -> int:
        """Read a number the model needs to answer."""
        return 42

    async def search(self, args: Query) -> dict[str, int]:
        """Search the catalogue.

        Indented second paragraph, as a docstring has it.
        """
        raise ValueError(f"nothing for {args.q}")

    async def pick(self, args: Pick) -> Literal["glucose", "meals"]:
        """Pick one."""
        return "meals"

    async def plant(self, args: Tree) -> str:
        """Plant a tree."""
        raise ValueError("no room")

    async def nothing(self, args: Nothing) -> str:
        """Take an input without fields."""
        raise ValueError("nothing to do")


class Bare(Probe):
    @property
    def tools(self) -> list[Any]:
        return []


class Shapes(Probe):
    """What a tool may say of its result, and a tool without a docstring."""

    @property
    def tools(self) -> list[Any]:
        return [self.bare, self.rows, self.maybe, self.flag, self.ratio, self.boom]

    async def bare(self, args: Query) -> None:
        return None

    async def rows(self, args: Query) -> list[Row]:
        """Rows."""
        return [Row(name="one")]

    async def maybe(self, args: Query) -> int | None:
        """Maybe."""
        return None

    async def flag(self, args: Query) -> bool:
        """Flag."""
        return True

    async def ratio(self, args: Query) -> float:
        """Ratio."""
        return 0.5

    async def boom(self) -> str:
        """Fail."""
        raise ValueError("kaboom")


def text(words: str) -> types.Part:
    return types.Part(text=words)


def user(*parts: types.Part) -> types.Content:
    return types.Content(role="user", parts=list(parts))


def history() -> list[types.Content]:
    """A conversation with every kind of part that the brain keeps."""
    show = types.FunctionCall(id="call-7", name="show", args={"args": {"name": "glucose"}})
    search = types.FunctionCall(name="search", args={"args": {"q": "tea", "n": 3.0}})
    shown = types.FunctionResponse(id="call-7", name="show", response={"result": "shown"})
    missing = types.FunctionResponse(name="search", response={"error": "there is no such tool"})
    return [
        user(text("hello")),
        types.Content(
            role="model",
            parts=[
                types.Part(text="weighing it up", thought=True, thought_signature=b"sig-1"),
                types.Part(text="Opening it now."),
                types.Part(function_call=show, thought_signature=b"sig-2"),
                types.Part(function_call=search),
            ],
        ),
        user(types.Part(function_response=shown), types.Part(function_response=missing)),
        user(),
        user(
            text("and the meals?"),
            types.Part(inline_data=types.Blob(data=b"png", mime_type="image/png")),
        ),
    ]


def make(cls: type[Probe], sent: list[Any], **options: Any) -> Probe:
    async def answer(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(await request.aread()))
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, text="")

    transport = httpx.MockTransport(answer)
    http = types.HttpOptions(async_client_args={"transport": transport})
    client = genai.Client(api_key="test-key", vertexai=False, http_options=http)
    return cls(client=client, system_instruction="be brief", model="a-model", **options)


async def request(
    cls: type[Probe],
    build: Callable[[Probe], tuple[list[types.Content], types.GenerateContentConfig]],
    **options: Any,
) -> Any:
    sent: list[Any] = []
    brain = make(cls, sent, **options)
    async for _ in brain._model_stream(*build(brain)):
        pass
    (body,) = sent
    return body


def changed(brain: Probe) -> tuple[list[types.Content], types.GenerateContentConfig]:
    brain.system_instruction = "be very brief"
    return [user(text("hello"))], brain._turn_request(None)


LOW = types.ThinkingConfig(thinking_level=types.ThinkingLevel.LOW)

CALLS: list[tuple[type[Probe], str, dict[str, Any] | None]] = [
    (Probe, "show", {"args": {"name": "meals"}}),
    (Probe, "ping", {}),
    (Probe, "ping", None),
    (Probe, "ping", {"extra": 1}),
    (Probe, "lookup", {}),
    (Probe, "nope", {"args": {}}),
    (Probe, "show", {"args": {"name": "sleep"}}),
    (Probe, "show", {"args": {"name": "meals", "extra": True}}),
    (Probe, "show", {"args": "meals"}),
    (Probe, "show", {"args": None}),
    (Probe, "show", {"args": ["it's", 2.0, None, True]}),
    (Probe, "show", {"args": 2.0}),
    (Probe, "show", {}),
    (Probe, "show", None),
    (Probe, "show", {"name": "meals"}),
    (Probe, "search", {"args": {"q": 'it\'s "tea"\n', "tags": ["a"]}, "extra": {"n": 2.0}}),
    (Probe, "search", {"args": {"q": "चाय", "n": 1e3, "note": None}}),
    (Probe, "nothing", {"args": {}}),
    (Shapes, "bare", {"args": {"q": "x"}}),
    (Shapes, "maybe", {"args": {"q": "x"}}),
    (Shapes, "flag", {"args": {"q": "x"}}),
    (Shapes, "ratio", {"args": {"q": "x"}}),
    (Shapes, "boom", {}),
    (Shapes, "boom", {"whole": 10000000000.0, "half": 0.5, "in": {"it": [1.0]}}),
]


async def answer(cls: type[Probe], name: str, args: dict[str, Any] | None) -> dict[str, Any]:
    brain = make(cls, [])
    tools = brain._request_tools(brain._turn_request(None))
    call = types.FunctionCall(id="call-1", name=name, args=args)
    part = await brain._run(tools.get(name), call)
    assert part.function_response is not None
    # As JSON writes it: `[Row(...)]` is a list of objects.
    got = part.function_response.model_dump(mode="json", exclude_none=True)
    return {"brain": cls.__name__, "tool": name, "args": args, "answer": got}


def refused(role: str | None) -> str:
    try:
        make(Probe, []).append_to_context(types.Content(role=role, parts=[]))
    except ValueError as error:
        return str(error)
    raise SystemExit(f"append_to_context took {role!r}")


async def main() -> int:
    quiet()
    hello = [user(text("hello"))]
    doc = {
        "source": source(),
        "requests": {
            "no_tools": await request(Bare, lambda b: (hello, b._turn_request(None))),
            "none_without_tools": await request(
                Bare, lambda b: (hello, b._turn_request(ToolChoice.NONE))
            ),
            "answer_now_without_tools": await request(
                Bare, lambda b: (hello, b._answer_now_request(b._turn_request(None)))
            ),
            "auto": await request(Probe, lambda b: (history(), b._turn_request(ToolChoice.AUTO))),
            "none": await request(Probe, lambda b: (history(), b._turn_request(ToolChoice.NONE))),
            "only": await request(
                Probe, lambda b: (history(), b._turn_request(ToolChoice.only("show")))
            ),
            "answer_now": await request(
                Probe, lambda b: (history(), b._answer_now_request(b._turn_request(None)))
            ),
            "retry": await request(
                Probe, lambda b: ([*history(), b._retry_note_turn()], b._turn_request(None))
            ),
            "thinking_and_prompt": await request(Probe, changed, thinking=LOW),
            "shapes": await request(Shapes, lambda b: (hello, b._turn_request(None))),
        },
        "answers": [await answer(*call) for call in CALLS],
        "refused": {str(role): refused(role) for role in ("model", "system", None)},
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(doc, indent=2, ensure_ascii=False) + "\n")
    print(f"wrote {OUT.relative_to(ROOT)}: {len(doc['requests'])} requests, {len(CALLS)} answers")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
