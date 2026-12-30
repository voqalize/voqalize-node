"""The recorder between a conformance kit and a brain (CONTRACT.md, "Layer 7").

    .venv/bin/python -I python/relay.py --upstream ws://127.0.0.1:8787 --trace calls.jsonl

It forwards every WebSocket message both ways untouched, and writes each one to the trace, one
JSON object per line, decoded with the pinned Python SDK's codec: never with the code under
test. Its first line of output is the URL to dial. It runs until its input closes.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import dataclasses
import json
import sys
import time
from pathlib import Path
from typing import IO, Any
from urllib.parse import parse_qsl, urlsplit

import websockets
from loguru import logger
from websockets.asyncio.client import ClientConnection, connect
from websockets.asyncio.server import Server, ServerConnection, serve
from websockets.exceptions import ConnectionClosed, InvalidStatus
from websockets.http11 import Request, Response

from voqalize.sdk.wire import MalformedFrameError, WireSerializer
from voqalize.sdk.wire import _frames_pb2 as pb
from voqalize.sdk.wire.frames import RTVIFrame, SessionStartFrame

TO_BRAIN, TO_DRIVER = "d2b", "b2d"
#: Codes that no close frame can carry: they go on as 1000.
UNSENDABLE = {1005, 1006, 1015}
#: Neither leg may be narrower than the SDKs, nor drop a slow peer by itself.
SOCKET: dict[str, Any] = {"max_size": 64 << 20, "ping_interval": None, "compression": None}


def parse_auth(header: str | None) -> dict[str, Any]:
    """The bearer token's header and claims, not verified. Never its signature."""
    if not header:
        return {"scheme": "none"}
    if not header.startswith("Bearer "):
        return {"scheme": "other"}
    parts = header.removeprefix("Bearer ").split(".")
    if len(parts) != 3:
        return {"scheme": "bearer", "error": "not a JWT (want 3 dot-separated parts)"}
    try:
        jose, claims = (
            json.loads(base64.urlsafe_b64decode(p + "=" * (-len(p) % 4))) for p in parts[:2]
        )
    except ValueError as exc:
        return {"scheme": "bearer", "error": str(exc)}
    return {"scheme": "bearer", "header": jose, "claims": claims}


def plain(value: Any) -> Any:
    """A frame's field as JSON holds it."""
    if dataclasses.is_dataclass(value) and not isinstance(value, type):
        return {f.name: plain(getattr(value, f.name)) for f in dataclasses.fields(value)}
    if isinstance(value, (set, frozenset)):
        return sorted(plain(v) for v in value)
    if isinstance(value, (list, tuple)):
        return [plain(v) for v in value]
    return value


async def decode(data: bytes) -> dict[str, Any]:
    """One message as the read loops of the SDKs see it. JSON in it stays the text it was."""
    try:
        frame = await WireSerializer().deserialize_message(data)
    except MalformedFrameError as exc:
        return {"frame": "(undecodable)", "error": str(exc), "hex": data.hex()}
    if frame is None:
        return {"frame": "(unknown)", "hex": data.hex()}
    fields = plain(frame)
    if isinstance(frame, SessionStartFrame):
        fields["init"] = pb.Envelope.FromString(data).session_start.init
    elif isinstance(frame, RTVIFrame):
        fields["data"] = pb.Envelope.FromString(data).rtvi.data
    # What the wire did not carry is left out.
    fields = {k: v for k, v in fields.items() if v is not None}
    return {"frame": type(frame).__name__.removesuffix("Frame"), "fields": fields}


class Call:
    """One connection's part of the trace."""

    def __init__(self, relay: Relay, number: int) -> None:
        self.relay, self.number, self.seq = relay, number, 0
        self.start = time.monotonic()
        self.ended = False
        self.brain: ClientConnection | None = None

    def record(self, kind: str, direction: str, **rest: Any) -> None:
        self.seq += 1
        ms = round((time.monotonic() - self.start) * 1000, 3)
        event = {
            "conn": self.number,
            "seq": self.seq,
            "t_ms": ms,
            "kind": kind,
            "dir": direction,
            **rest,
        }
        self.relay.out.write(json.dumps(event, ensure_ascii=False) + "\n")
        self.relay.out.flush()

    async def pump(self, direction: str, source: Any, target: Any) -> None:
        """Forwards until ``source`` ends, and then ends ``target`` in the same way."""
        while True:
            try:
                message = await source.recv()
            except ConnectionClosed as exc:
                await self.end(direction, exc, target)
                return
            note = {}
            try:
                await target.send(message)
            except ConnectionClosed as exc:
                note = {"note": f"relay: not delivered: {exc}"}
            if isinstance(message, str):
                self.record("text", direction, text=message, **note)
            else:
                self.record("frame", direction, **await decode(message), **note)

    async def end(self, direction: str, exc: ConnectionClosed, target: Any) -> None:
        """Only the first side to end is recorded: the other one's close is its echo."""
        if self.ended:
            return
        self.ended = True
        if exc.rcvd is None:
            self.record("drop", direction, note=str(exc))
            target.transport.abort()
            return
        code, note = int(exc.rcvd.code), {}
        if code in UNSENDABLE:
            note = {"note": "relay: forwarded as 1000"}
        self.record("close", direction, code=code, reason=exc.rcvd.reason, **note)
        await target.close(1000 if note else code, exc.rcvd.reason)


class Relay:
    """Serves the driver's side and dials the brain once per connection."""

    def __init__(self, upstream: str, out: IO[str]) -> None:
        self.upstream, self.out = upstream.rstrip("/"), out
        self.calls = 0

    async def dial(self, driver: ServerConnection, request: Request) -> Response | None:
        """Dials the brain first, so that a refused upgrade reaches the driver as the same status."""
        self.calls += 1
        call = Call(self, self.calls)
        url = urlsplit(request.path)
        auth = request.headers.get("Authorization")
        query = dict(parse_qsl(url.query, keep_blank_values=True))
        call.record("open", TO_BRAIN, path=url.path, query=query, auth=parse_auth(auth))
        headers = {"Authorization": auth} if auth else None
        try:
            call.brain = await connect(
                self.upstream + request.path, additional_headers=headers, **SOCKET
            )
        except (InvalidStatus, OSError, websockets.InvalidHandshake) as exc:
            status = exc.response.status_code if isinstance(exc, InvalidStatus) else 502
            call.record("rejected", TO_DRIVER, status=status, note=str(exc))
            return driver.respond(status, "refused\n")
        driver.call = call  # type: ignore[attr-defined]
        return None

    async def handle(self, driver: ServerConnection) -> None:
        call: Call = driver.call  # type: ignore[attr-defined]
        await asyncio.gather(
            call.pump(TO_BRAIN, driver, call.brain), call.pump(TO_DRIVER, call.brain, driver)
        )

    async def start(self) -> Server:
        return await serve(self.handle, "127.0.0.1", 0, process_request=self.dial, **SOCKET)


async def main() -> None:
    ap = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    ap.add_argument("--upstream", required=True, help="the brain's ws:// URL")
    ap.add_argument("--trace", required=True, help="the file to write")
    args = ap.parse_args()
    # A body that the codec skips is in the trace already.
    logger.disable("voqalize")
    with Path(args.trace).open("w", encoding="utf-8") as out:
        server = await Relay(args.upstream, out).start()
        async with server:
            print(f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}", flush=True)
            await asyncio.get_running_loop().run_in_executor(None, sys.stdin.read)


if __name__ == "__main__":
    asyncio.run(main())
