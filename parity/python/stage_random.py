"""Write stage_random.json: random Stage cases and what Python does in them, for the unit tests of ours.

    .venv/bin/python -I python/stage_random.py [--seed N] [--times N]

The same on every run. A case has the format of stage/cases (CONTRACT.md, "Layer 4"): moves, cues, messages of the
page, turns, time that goes by, and callbacks that call the Stage back, in any order. {"cases": [...], "results": [...]}.

A case in which an error leaves the Stage is not written: those are issues 308 to 310, which stage/cases pins. Numbers
are small, and no whole one is written as 2.0, so that nothing is an approved difference: Node must give the very same lines.

With --seed and --times it writes other and more cases, for a longer comparison by hand: run the test on them, then
`make stage-random` again.
"""

import argparse
import json
import random
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).parent))  # -I leaves it out

from stage_runner import quiet, run_one

GENERATED = Path(__file__).resolve().parents[1] / "generated"

MOVES = [
    {"id": "core.show", "verb": "show", "class": "look", "args": ["target"]},
    {
        "id": "core.page",
        "verb": "page",
        "class": "navigate",
        "args": ["path", "part"],
        "claims": ["opening the * page"],
    },
    {
        "id": "shop.filter",
        "verb": "filter",
        "class": "reversible",
        "args": ["facet", "value"],
        "objects": ["filter", "sizes"],
    },
    {
        "id": "cart.add",
        "verb": None,
        "class": "confirmed",
        "args": ["product"],
        "claims": ["adding it"],
        "objects": ["cart"],
    },
]
SPEC = {
    "stage": 1,
    "id": "shop",
    "moves": [
        {**m, "args": [{"name": a} for a in m["args"]], "say": "x" if m["verb"] else ""}
        for m in MOVES
    ],
    "slices": [
        {
            "id": "cart",
            "window": 2,
            "fields": [
                {"name": "count", "type": "integer"},
                {"name": "open", "type": "boolean", "optional": True},
                {"name": "email", "private": True},
                {
                    "name": "items",
                    "type": "array",
                    "fields": [{"name": "name"}, {"name": "qty", "type": "integer"}],
                },
                {
                    "name": "ship",
                    "type": "object",
                    "fields": [{"name": "city"}, {"name": "days", "type": "number"}],
                },
            ],
        },
        {"id": "view", "fields": [{"name": "label"}, {"name": "tags", "type": "array"}]},
    ],
    "events": [
        {
            "id": "cart.set",
            "slice": "cart",
            "op": "set",
            "note": "{by} has {count:>4} of {open!r}",
            "react": "speak",
            "ask": "Offer help with {count}.",
        },
        {"id": "cart.changed", "slice": "cart", "note": "{by} changed the cart"},
        {"id": "cart.emptied", "slice": "cart", "op": "clear"},
        {"id": "view.changed", "slice": "view", "note": "{label} is what {by} reads"},
        {"id": "view.quiet", "slice": "view", "note": "never", "react": "silent"},
    ],
}
WORDS = ["Rooms", "rooms", "\u00f1u", "", "/a b", "it's", "\U0001f6cf", "X", "3", "\u01c6x"]
SAID = [
    "I'm opening the big page.",
    "Opening the page?",
    "I'll add it to the cart.",
    "I'm adding it now.",
    "Let me show you the sizes.",
    "Here it is.",
    "Voy a abrir el filter.",
    "One, two",
]
CUES = [
    "{show: Rooms}",
    "{show: rooms}",
    "{page: /a | b}",
    "{page}",
    "{filter: a|b|c}",
    "{dance: x}",
]
PHASES = ["queued", "loading", "waiting_site", "ringing", "acting", "confirming"]
OUTCOMES = ["applied"] * 6 + ["partial", "refused", "failed", "undone", "unknown"]
IDS = [m["id"] for m in MOVES]
CALLBACKS = ["dispatch", "resolve", "backstop", "on_drop", "on_progress", "on_unkept", "on_landed"]
CALLBACKS += ["fits"]


class Random(random.Random):
    """One case after another."""

    def chance(self, p: float) -> bool:
        return self.random() < p

    def ref(self) -> str:
        return f"c{self.choice([1, 2, 3, 4, 5, 6, 7, 8, 12])}"

    def value(self) -> Any:
        return self.choice([*WORDS, 1, 0, -0.0, 7, -2, True, False, None, ["a", "b"], []])

    def args(self, move: str) -> Any:
        names = next(m["args"] for m in MOVES if m["id"] == move)
        # Few values, so that the same move is asked for twice.
        few = ["a", 1, True] if self.chance(0.7) else [self.value()]
        return {name: self.choice(few) for name in names if self.chance(0.8)}

    def data(self) -> dict[str, Any]:
        item = lambda: self.choice([{"name": "T", "qty": 1}, {"name": "T", "qty": True}, "no", {}])  # noqa: E731
        fields = {
            "count": self.choice([1, 2, True, "2", None]),
            "open": self.choice([True, False, None, 1]),
            "email": "a@b.c",
            "items": self.choice([[item() for _ in range(self.randint(0, 4))], None, {}]),
            "ship": self.choice(
                [{"city": "Z", "days": 2.5}, {"days": -0.0}, {"days": 0}, {"city": 1}, []]
            ),
            "label": self.choice(WORDS),
            "tags": [self.choice([*WORDS, 1, None]) for _ in range(self.randint(0, 23))],
            "__proto__": {"count": 9},
        }
        return {name: value for name, value in fields.items() if self.chance(0.5)}

    def message(self) -> dict[str, Any]:
        kind = self.choice(["result"] * 6 + ["progress"] * 2 + ["event"] * 4 + ["hello"])
        ref = {"call_ref": self.ref(), "move": self.choice(IDS)}
        if kind == "result":
            more = {
                "detail": self.choice([None, "", "8 it's"]),
                "moved": self.chance(0.15),
                "refused": [{"arg": "a", "why": "w", "options": ["x"]}]
                * self.choice([0, 0, 0, 1, 2]),
                "ms": self.randint(0, 9),
                "fired": self.choice([None, "anchor", "clock"]),
                "received_ms": self.choice([None, 0, 5]),
                "lag_ms": self.choice([None, 3]),
            }
            payload = {**ref, "outcome": self.choice(OUTCOMES), **more}
        elif kind == "progress":
            payload = {**ref, "phase": self.choice(PHASES), "ms": self.randint(0, 9)}
        elif kind == "event":
            name = self.choice([*(e["id"] for e in SPEC["events"]), "nope"])
            payload = {
                "name": name,
                "by": self.choice(["visitor", "visitor", "agent"]),
                "data": self.data(),
            }
        else:
            payload = {"runtime": "r", "contract": self.choice([1, 1, 2]), "url": "u"}
        return {"page": {"event": f"stage_{kind}", "payload": payload}}

    def turn(self) -> dict[str, Any]:
        units = []
        for _ in range(self.choice([1, 1, 2])):
            parts = [
                self.choice(SAID if self.chance(0.6) else CUES) for _ in range(self.randint(1, 5))
            ]
            text = " ".join(parts)
            chunks = []
            while text:
                n = self.choice([3, 9, 50])
                chunks.append(text[:n])
                text = text[n:]
            units.append({"chunks": chunks, "end": self.chance(0.9)})
        return {"turn": units}

    def quick(self) -> dict[str, Any]:
        """A step that does not wait, which a callback may take too."""
        move = self.choice(IDS)
        cue = {
            "verb": self.choice(["show", "page", "filter", "dance"]),
            "args": [self.choice(WORDS) for _ in range(self.randint(0, 2))],
            "at": self.choice(["", "I'm adding it now", "Here it"]),
            "before": self.randint(0, 9),
            "auto": self.chance(0.3),
            "resolved": self.choice([None, None, ["r"]]),
            "sentence": "Here it is.",
        }
        landed = {
            "moves": self.choice([move, IDS, [move]]),
            "event": self.choice([None, {"a": 1}, "x", 3, True, [1]]),
            "call_ref": self.choice([None, None, self.ref()]),
        }
        if self.chance(0.4):
            landed["fits"] = [self.ref(), self.ref(), "c1", "c2"]
        send = {
            "move": move,
            "args": self.args(move),
            "when": self.choice(["now", "quiet"]),
            "queue": self.chance(0.7),
        }
        steps: list[tuple[int, dict[str, Any]]] = [
            (16, {"send": send}),
            (5, {"cue": cue}),
            (22, self.message()),
            (8, {"landed": landed}),
            (14, {"advance_ms": self.choice([0, 125, 1000, 2875, 3000, 6000, 8000, 10000, 60000])}),
            (4, {"expire": {}}),
            (4, {"abandon": {"call_ref": self.ref(), "detail": self.choice([None, "", "gone"])}}),
            (3, {"holding": self.choice([{}, {"after_ms": 1000}])}),
            (3, {"running": {}}),
            (3, {"take_lines": {}}),
            (2, {"reaction": {}}),
            (3, {"take_reaction": {}}),
            (1, {"visitor_spoke": {}}),
            (1, {"begin_turn": {}}),
            (3, {"end_turn": {}}),
            (6, {"state": {}}),
            (1, {"move_of": self.ref()}),
            (3, {"shown": self.ref()}),
            (4, {"mirror": self.choice(["cart", "view", "nope"])}),
        ]
        return self.choices([s for _, s in steps], [w for w, _ in steps])[0]

    def options(self) -> dict[str, Any]:
        out: dict[str, Any] = {}
        if self.chance(0.4):
            out["result_timeout_ms"] = self.choice([1000, 8000])
        if self.chance(0.3):
            out["result_timeouts_ms"] = {"look": 2000}
        if self.chance(0.4):
            rules = [{"args": ["Rooms"], "to": None}, {"move": "core.show", "to": "upper"}]
            out["resolve"] = {"rules": rules[: self.randint(0, 2)]}
        if self.chance(0.3):
            out["backstop"] = [{"contains": "cart", "placed": "none", "add": [["show", ["Cart"]]]}]
        if self.chance(0.7):
            lines = ["Done.", "It's \u00e9 here", "", None]
            out["on_landed"] = {move: self.choice(lines) for move in IDS}
        if self.chance(0.6):
            out["reenter"] = {
                name: [
                    self.quick() if self.chance(0.7) else None for _ in range(self.randint(1, 6))
                ]
                for name in CALLBACKS
                if self.chance(0.4)
            }
        return out

    def case(self, name: str) -> dict[str, Any]:
        steps = [
            {"watch": {"sleeps": self.randint(1, 6), "poll_ms": self.choice([125, 1000])}}
            if self.chance(0.03)
            else self.turn()
            if self.chance(0.1)
            else self.quick()
            for _ in range(self.randint(5, 40))
        ]
        return {
            "name": name,
            "options": self.options(),
            "spec": SPEC,
            "mirror": True,
            "steps": steps,
        }


def main() -> None:
    options = argparse.ArgumentParser()
    options.add_argument("--seed", type=int, default=20261231)
    options.add_argument("--times", type=int, default=1)
    given = options.parse_args()

    quiet()
    rng = Random(given.seed)
    cases, results = [], []
    while len(cases) < 600 * given.times:
        case = rng.case(f"random_{len(cases)}")
        got = run_one(case)
        if any(line.startswith("raised ") for step in got["steps"] for line in step["events"]):
            continue
        cases.append(case)
        results.append(got)
    # As ASCII: half a surrogate pair has no other form.
    text = json.dumps({"cases": cases, "results": results}, separators=(",", ":"))
    (GENERATED / "stage_random.json").write_text(text + "\n", encoding="utf-8")
    print(f"stage_random.json: {len(cases)} cases")


if __name__ == "__main__":
    main()
