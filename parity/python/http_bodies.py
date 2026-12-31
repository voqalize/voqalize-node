"""Write http/bodies.json: what the real google-genai and openai packages send for a few scripts.

    .venv/bin/python -I python/http_bodies.py

Layer 5 records what a brain asks its client for. This records what then leaves
the process, for "Bodies on the wire" in CONTRACT.md: the scripts below run as in
contract_runner.py, but with the packages' own clients over a transport that
answers in place of the network. Each request is its method, its path with the
query, and its body as JSON.
"""

from __future__ import annotations

import asyncio
import json
import sys
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]  # parity/
sys.path.insert(0, str(ROOT / "python"))

import httpx
from google import genai
from openai import AsyncOpenAI

import contract_runner as contract
from cases_runner import quiet, source

OUT = ROOT / "generated" / "http" / "bodies.json"
KEY = "test-key"
# One for each shape of request. None waits for a gate or breaks its stream.
SCRIPTS = (
    "a_leaked_call_is_never_spoken",
    "a_plain_turn_is_one_unit",
    "a_thought_signature_goes_back_with_its_part",
    "a_tool_gets_the_arguments_the_model_sent",
    "a_tool_reaches_the_session",
    "a_tool_result_nested_with_unsorted_keys",
    "a_tool_result_of_null",
    "a_tool_result_with_special_floats",
    "a_tool_that_raises_is_answered_not_dropped",
    "a_unit_cut_off_keeps_only_what_was_delivered",
    "calls_run_in_the_order_the_model_produced_them",
    "every_request_extends_the_last",
    "interleaved_reasoning_survives_a_cut_unit",
    "reasoning_goes_back_unspoken",
    "respond_with_none_declares_but_may_not_call",
    "respond_with_only_an_awaited_tool_calls_it_until_the_budget",
    "the_last_hop_must_answer",
)


class Wire:
    """Answers every request with the script's next hop, and keeps what was asked."""

    def __init__(self, engine: str, hops: list[Any]) -> None:
        self._engine = engine
        self._hops = [contract.hop_of(h) for h in hops]
        self.requests: list[dict[str, Any]] = []

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(await request.aread())
        path = request.url.raw_path.decode()
        self.requests.append({"method": request.method, "path": path, "body": body})
        hop = self._hops.pop(0) if self._hops else {"items": [], "finish": "stop"}
        mode = body.get("toolConfig", {}).get("functionCallingConfig", {}).get("mode")
        if mode == "NONE" or body.get("tool_choice") == "none":
            hop = contract.no_calls(hop)
        events = [e async for e in self._events(hop)]
        text = "".join(f"data: {json.dumps(e)}\n\n" for e in events)
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, text=text)

    async def _events(self, hop: dict[str, Any]) -> AsyncIterator[Any]:
        if self._engine == "openai":
            for event in contract.openai_events(hop, contract.Gates()):
                yield event
            return
        # The scripted client's own chunks, as the API writes them.
        models = contract._GeminiModels([hop], contract.Gates())
        config = contract.types.GenerateContentConfig()
        stream = await models.generate_content_stream(model="", contents=[], config=config)
        async for chunk in stream:
            yield chunk.model_dump(mode="json", by_alias=True, exclude_none=True)


def build(engine: str, script: dict[str, Any], gates: contract.Gates) -> tuple[Any, Wire]:
    """contract_runner.build, with the real client in the brain."""
    brain, _ = scripted(engine, script, gates)
    wire = Wire(engine, script.get("hops", []))
    transport = httpx.MockTransport(wire)
    if engine == "openai":
        http = httpx.AsyncClient(transport=transport)
        brain._client = AsyncOpenAI(api_key=KEY, http_client=http, max_retries=0)
    else:
        options = contract.types.HttpOptions(async_client_args={"transport": transport})
        brain._client = genai.Client(api_key=KEY, vertexai=False, http_options=options)
    return brain, wire


scripted = contract.build


async def inline(fn: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
    """asyncio.to_thread without the thread, which the virtual loop cannot wait for."""
    return fn(*args, **kwargs)


def main() -> int:
    quiet()
    contract.build = build
    asyncio.to_thread = inline
    runs = []
    for script in contract.load_scripts():
        if script["name"] not in SCRIPTS:
            continue
        for engine in contract.engines_of(script):
            got = contract.run_one(script, engine)
            requests = [r for step in got["steps"] for r in step["requests"]]
            if got["ended"] != "ok" or not requests:
                raise SystemExit(
                    f"{script['name']} [{engine}]: {got['ended']}, {len(requests)} sent"
                )
            runs.append({"name": script["name"], "engine": engine, "requests": requests})
    if {r["name"] for r in runs} != set(SCRIPTS):
        raise SystemExit("a script of the list is not in contract/")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    doc = {"source": source(), "runs": runs}
    OUT.write_text(json.dumps(doc, indent=2, ensure_ascii=False, sort_keys=True) + "\n")
    print(f"wrote {OUT.relative_to(ROOT)}: {len(runs)} runs")
    return 0


if __name__ == "__main__":
    sys.exit(main())
