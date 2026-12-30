"""The relay changes nothing that it forwards, and writes down all of it.

.venv/bin/python -I python/test_relay.py
"""

from __future__ import annotations

import asyncio
import contextlib
import io
import json
import sys
import unittest
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))

from loguru import logger
from websockets.asyncio.client import connect
from websockets.asyncio.server import ServerConnection, serve
from websockets.exceptions import ConnectionClosed, InvalidStatus

from relay import Relay, parse_auth
from voqalize.sdk.wire import (
    ErrorFrame,
    FinalizeFrame,
    RTVIFrame,
    RTVIType,
    SpeechEndFrame,
    TurnStepFrame,
    UserMessageFrame,
    WireSerializer,
)

UNKNOWN = b"\xfa\x07\x02hi"  # a body with number 127, which no version has
BROKEN = b"\xff\x01"


async def brain(ws: ServerConnection) -> None:
    """Sends everything back; closes or drops when the URL says so."""
    path = ws.request.path if ws.request else ""
    if "close=4000" in path:
        await ws.close(4000, "unauthorized")
    elif "drop" in path:
        ws.transport.abort()
    else:
        async for message in ws:
            await ws.send(message)


def refuse(ws: ServerConnection, request: Any) -> Any:
    return None if "Authorization" in request.headers else ws.respond(401, "no")


class RelayTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        logger.disable("voqalize")
        self.out = io.StringIO()
        self.brain = await serve(brain, "127.0.0.1", 0, process_request=refuse)
        relay = Relay(f"ws://127.0.0.1:{self.brain.sockets[0].getsockname()[1]}", self.out)
        self.server = await relay.start()
        self.url = f"ws://127.0.0.1:{self.server.sockets[0].getsockname()[1]}"

    async def asyncTearDown(self) -> None:
        for server in (self.server, self.brain):
            server.close()
            await server.wait_closed()

    def dial(self, path: str) -> Any:
        return connect(self.url + path, additional_headers={"Authorization": "Bearer x.y"})

    def events(self, direction: str) -> list[dict[str, Any]]:
        rows = [json.loads(line) for line in self.out.getvalue().splitlines()]
        return [r for r in rows if r["dir"] == direction]

    async def ended(self, calls: int) -> None:
        """A side's close is written a moment after the other side has seen it."""
        async with asyncio.timeout(5):
            while (
                sum(
                    line.count('"kind": "close"') + line.count('"kind": "drop"')
                    for line in self.out.getvalue().splitlines()
                )
                < calls
            ):
                await asyncio.sleep(0.005)

    async def test_every_message_goes_through_and_is_written_down(self) -> None:
        frames = [
            UserMessageFrame(turn_id=2**64 - 1, text="नमस्ते", language="hi"),
            RTVIFrame(type=RTVIType.UI_COMMAND, data={"b": 1.0, "a": "é"}),
            TurnStepFrame(turn_id=1, kind="tool", name="x", counts={"n": 2}),
            SpeechEndFrame(speech_id=7),
        ]
        sent: list[Any] = [await WireSerializer().serialize(f) for f in frames]
        sent += [UNKNOWN, BROKEN, b"", "some text"]
        async with self.dial("/brain?session_id=s1&x=") as ws:
            for message in sent:
                await ws.send(message)
                assert await ws.recv() == message
            await ws.close(1000, "bye")
        await self.ended(1)
        opened, *there, closed = self.events("d2b")
        assert (opened["path"], opened["query"]) == ("/brain", {"session_id": "s1", "x": ""})
        assert (closed["kind"], closed["code"], closed["reason"]) == ("close", 1000, "bye")

        def content(events: list[dict[str, Any]]) -> list[dict[str, Any]]:
            return [
                {k: v for k, v in e.items() if k not in ("conn", "seq", "t_ms", "dir")}
                for e in events
            ]

        assert content(there) == content(self.events("b2d"))
        user, rtvi, step, end, unknown, broken, empty, text = there
        assert user["frame"] == "UserMessage"
        assert user["fields"] == {"turn_id": 2**64 - 1, "text": "नमस्ते", "language": "hi"}
        assert rtvi["fields"] == {"type": "ui-command", "data": '{"b": 1.0, "a": "\\u00e9"}'}
        assert step["fields"]["counts"] == {"n": 2}
        assert "first_output_ms" not in step["fields"]
        assert (end["frame"], end["fields"]) == ("SpeechEnd", {"speech_id": 7})
        assert (unknown["frame"], unknown["hex"]) == ("(unknown)", UNKNOWN.hex())
        assert (broken["frame"], broken["hex"]) == ("(undecodable)", BROKEN.hex())
        assert "parse failed" in broken["error"]
        assert empty["frame"] == "(unknown)"
        assert (text["kind"], text["text"]) == ("text", "some text")

    async def test_zero_empty_text_and_false_are_written_down(self) -> None:
        frames = [
            UserMessageFrame(turn_id=0, text="", language=""),
            FinalizeFrame(speech_id=0, heard_text=""),
            ErrorFrame(message="", fatal=False),
            TurnStepFrame(turn_id=0, kind="tool", name="", start_ms=0, duration_ms=0, counts={}),
        ]
        async with self.dial("/") as ws:
            for frame in frames:
                await ws.send(await WireSerializer().serialize(frame))
                await ws.recv()
        await self.ended(1)
        user, heard, error, step = (e["fields"] for e in self.events("d2b")[1:-1])
        assert user == {"turn_id": 0, "text": "", "language": ""}
        assert heard == {"speech_id": 0, "heard_text": ""}
        assert (error["message"], error["fatal"]) == ("", False)
        assert {k: step[k] for k in ("turn_id", "name", "start_ms", "duration_ms", "counts")} == {
            "turn_id": 0,
            "name": "",
            "start_ms": 0,
            "duration_ms": 0,
            "counts": {},
        }

    async def test_a_close_and_a_drop_reach_the_driver(self) -> None:
        for path, code in (("/?close=4000", 4000), ("/?drop", None)):
            async with self.dial(path) as ws:
                with contextlib.suppress(ConnectionClosed):
                    await ws.recv()
                    raise AssertionError("still open")
            assert ws.close_code == (code or 1006)
        await self.ended(2)
        closed, dropped = self.events("b2d")
        assert (closed["code"], closed["reason"]) == (4000, "unauthorized")
        assert (dropped["conn"], dropped["kind"]) == (2, "drop")
        assert [e["kind"] for e in self.events("d2b")] == ["open", "open"]

    async def test_a_refused_dial_reaches_the_driver(self) -> None:
        status = 0
        try:
            await connect(f"{self.url}/?session_id=s")
        except InvalidStatus as exc:
            status = exc.response.status_code
        assert status == 401
        assert [(e["kind"], e["status"]) for e in self.events("b2d")] == [("rejected", 401)]

    def test_the_token_is_read_but_not_its_signature(self) -> None:
        read = parse_auth("Bearer eyJhIjoxfQ.eyJiIjoyfQ.c2ln")
        assert read == {"scheme": "bearer", "header": {"a": 1}, "claims": {"b": 2}}
        assert parse_auth(None) == {"scheme": "none"}
        assert parse_auth("Basic x") == {"scheme": "other"}
        assert "error" in parse_auth("Bearer x.y")
        assert "error" in parse_auth("Bearer !.y.z")


if __name__ == "__main__":
    unittest.main()
