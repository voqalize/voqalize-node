"""Host a brain for layer 7 (CONTRACT.md, "Layer 7").

    .venv/bin/python -I python/brain.py {reference|plain} <public-key.pem>

``reference`` is the kit's ConformanceBrain, ``plain`` implements only on_user_message. It
serves the brain on a free port of this machine, checks tokens with the key, prints its URL as
one line and runs until its input closes. runners/brain.ts is the same in Node.
"""

from __future__ import annotations

import asyncio
import sys
from collections.abc import AsyncGenerator
from pathlib import Path

from voqalize.conformance import ConformanceBrain, brain_server
from voqalize.sdk import (
    Brain,
    Session,
    Speech,
    SpeechChunk,
    SpeechEnd,
    SpeechStart,
    UserMessage,
)

PLAIN_REPLY = "Happy to help with that."


class PlainBrain(Brain):
    """Answers every turn in its own words, and does nothing else: no greeting, no other hook."""

    async def on_user_message(
        self, session: Session, msg: UserMessage
    ) -> AsyncGenerator[Speech, None]:
        yield SpeechStart()
        yield SpeechChunk(PLAIN_REPLY)
        yield SpeechEnd()


BRAINS: dict[str, type[Brain]] = {"reference": ConformanceBrain, "plain": PlainBrain}


async def main() -> None:
    if len(sys.argv) != 3 or sys.argv[1] not in BRAINS:
        sys.exit("usage: brain.py {reference|plain} <public-key.pem>")
    public_pem = Path(sys.argv[2]).read_text()
    async with brain_server(BRAINS[sys.argv[1]], public_keys=public_pem) as server:
        print(server.url, flush=True)
        await asyncio.get_running_loop().run_in_executor(None, sys.stdin.read)


if __name__ == "__main__":
    asyncio.run(main())
