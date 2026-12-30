"""Write app_events/parse.json: what the pinned Python SDK's AppEvents.parse returns for about 3,000 messages.

Each message is parsed twice, just as json.loads read it. "lax" is what a brain gets: pydantic takes "5"
for 5 unless it is told to be strict. "strict" is what the same models return when they are strict, to tell
apart the causes of a difference. test/app-events-table.test.ts holds Node to "lax", and counts each cause.

    .venv/bin/python python/app_events_gen.py
"""

from __future__ import annotations

import json
import random
from pathlib import Path
from typing import Annotated, Any

from loguru import logger
from pydantic import BaseModel, ConfigDict, Strict

from voqalize.sdk.app_events import AppEvent, AppEvents
from voqalize.sdk.events import RTVIMessage
from voqalize.sdk.wire import RTVIType

OUT = Path(__file__).resolve().parents[1] / "generated" / "app_events" / "parse.json"


def events(strict: bool) -> AppEvents:
    config = ConfigDict(strict=strict)
    # A strict model does not make the models inside it strict, and would refuse a list for a tuple.
    whole: Any = Annotated[int, Strict(strict)]

    class Inner(BaseModel):
        """A plain model: a field it does not have is ignored."""

        x: whole

    class InnerF(AppEvent):
        """An event inside an event: a field it does not have is refused."""

        x: whole

    class Two(AppEvent, name="e_two"):
        model_config = config
        item_id: str
        quantity: int

    fields: dict[str, Any] = {
        "e_str": (str, ...),
        "e_int": (int, ...),
        "e_float": (float, ...),
        "e_bool": (bool, ...),
        "e_optreq": (int | None, ...),
        "e_def": (int, 0),
        "e_defnone": (str | None, None),
        "e_list": (list[int], ...),
        "e_dict": (dict[str, int], ...),
        "e_nested": (Inner, ...),
        "e_nestedf": (InnerF, ...),
        "e_nestedl": (list[Inner], ...),
        "e_pair": (Annotated[tuple[int, int], Strict(False)], ...),
        "e_listf": (list[float], ...),
        # Fields that say little of their value. They are in FIXED only.
        "e_any": (Any, ...),
        "e_id": (str | int | float, ...),
        "e_free": (dict[str, Any], ...),
    }
    models: list[type[AppEvent]] = []
    for name, (kind, default) in fields.items():
        body: dict[str, Any] = {"__annotations__": {"v": kind}, "__module__": __name__}
        body["model_config"] = config
        if default is not ...:
            body["v"] = default
        models.append(type(AppEvent)(name, (AppEvent,), body, name=name))
    return AppEvents(*models, Two)


LAX, STRICT = events(strict=False), events(strict=True)
LOOSE = ("e_any", "e_id", "e_free")
NAMES = [event.__voqal_event__ for event in LAX if event.__voqal_event__ not in LOOSE]
ROWS: list[dict[str, Any]] = []


def parsed(by: AppEvents, body: str) -> Any:
    event = by.parse(RTVIMessage(type=RTVIType.UI_EVENT, data=json.loads(body)))
    return event and {"event": event.__voqal_event__, "payload": event.model_dump()}


def add(body: str) -> None:
    ROWS.append({"data": body, "lax": parsed(LAX, body), "strict": parsed(STRICT, body)})


FIXED = [
    '{"event":"e_nested","payload":{"v":{"x":1,"zz":2}}}',
    '{"event":"e_nested","payload":{"v":{"x":"0"}}}',
    '{"event":"e_nested","payload":{"v":{"zz":2}}}',
    '{"event":"e_nestedl","payload":{"v":[{"x":1,"zz":2},{"x":2}]}}',
    '{"event":"e_nestedf","payload":{"v":{"x":1,"zz":2}}}',
    '{"event":"e_nestedf","payload":{"v":{"x":1}}}',
    '{"event":"e_nested","payload":{"v":{"x":1},"zz":2}}',
    '{"event":"e_pair","payload":{"v":[1,2]}}',
    '{"event":"e_pair","payload":{"v":[1,2,3]}}',
    '{"event":"e_pair","payload":{"v":[1]}}',
    '{"event":"e_listf","payload":{"v":[1,2.5]}}',
    '{"event":"e_dict","payload":{"v":{"":1,"constructor":2}}}',
    '{"event":"e_two","payload":{"item_id":"a","quantity":1}}',
    '{"event":"e_two","payload":{"item_id":"a","quantity":1,"zz":1}}',
    '{"event":"e_two","payload":{"quantity":1}}',
    '{"event":"e_def"}',
    '{"event":"e_def","payload":{"v":null}}',
    '{"event":"e_optreq","payload":{}}',
    '{"event":"e_str","payload":{"v":"\\ud800"}}',
    '{"event":"e_str","payload":{"v":"\\ud83d\\ude00"}}',
    '{"event":"constructor","payload":{}}',
    '{"event":"e_int","payload":{"v":"5"}}',
    '{"event":"e_int","payload":{"v":2.0}}',
    '{"event":"e_int","payload":{"v":-0}}',
    '{"event":"e_int","payload":{"v":9007199254740991}}',
    '{"event":"e_int","payload":{"v":9007199254740992}}',
    '{"event":"e_float","payload":{"v":9007199254740993}}',
    '{"event":"e_float","payload":{"v":NaN}}',
    '{"event":"e_float","payload":{"v":Infinity}}',
    '{"event":"e_float","payload":{"v":-1e400}}',
    '{"event":"e_int","payload":{"v":NaN}}',
    '{"event":"e_int","payload":{"v":1e300}}',
    '{"event":"e_int","payload":{"v":Infinity}}',
    '{"event":"e_int","payload":{"v":-Infinity}}',
    '{"event":"e_int","payload":{"v":1e400}}',
    '{"event":"e_float","payload":{"v":9007199254740992}}',
    '{"event":"e_float","payload":{"v":1e300}}',
    '{"event":"e_float","payload":{"v":-Infinity}}',
    '{"event":"e_float","payload":{"v":1e400}}',
]

# The same numbers wherever the field does not say that it is for numbers.
NUMBERS = [
    "9007199254740991",
    "9007199254740992",
    "-9007199254740993",
    "1" + "0" * 30,
    "2.5",
    "NaN",
]
for number in [*NUMBERS, "-Infinity"]:
    FIXED += [
        f'{{"event":"e_any","payload":{{"v":{number}}}}}',
        f'{{"event":"e_any","payload":{{"v":[{{"id":{number}}}]}}}}',
        f'{{"event":"e_id","payload":{{"v":{number}}}}}',
        f'{{"event":"e_free","payload":{{"v":{{"id":{number}}}}}}}',
        f'{{"event":"e_nested","payload":{{"v":{{"x":1,"zz":{number}}}}}}}',
    ]

# What fits each field, so that enough of the random messages are events.
FITTING = {
    "e_str": ['"2"', '" "', '"\\ud800"'],
    "e_float": ["2", "2.5", "-0.0", "1e308"],
    "e_bool": ["true", "false"],
    "e_optreq": ["null", "2.0"],
    "e_defnone": ["null", '"é"'],
    "e_list": ["[]", "[1,2.0]", "[1,null]", "[-0]"],
    "e_dict": ["{}", '{"a":1}', '{"1":1,"01":2.0}', '{"x":1,"x":2}', '{"x":true}'],
    "e_nested": ['{"x":1}', '{"x":1.0,"X":1}', '{"x":null}'],
    "e_nestedf": ['{"x":1}', '{"x":1,"X":1}'],
    "e_nestedl": ["[]", '[{"x":1,"y":[]}]', '[{"x":1},{}]'],
    "e_pair": ["[1,2.0]", "[1,2,3]", "[1,true]"],
    "e_listf": ["[1,2.5]", "[5e-324]", '["1"]'],
}

SCALARS = ["0", "1", "-1", "2", "-0", "2.0", "2.5", "-0.0", "1e2", "1e16", "1e308", "5e-324"]
SCALARS += ["9007199254740993", "-9007199254740992", "9223372036854775808", "1" + "0" * 30]
SCALARS += ["NaN", "Infinity", "-Infinity", "1e400"]
SCALARS += ["9007199254740991", "-9007199254740991", "true", "false", "null", "1.0000000000000002"]
STRINGS = ["", " ", "2", " 2 ", "2.0", "1e2", "true", "null", "é", "\U0001f600", "a'b", "\u0000"]
KEYS = ["x", "y", "X", "1", "01", "a", "true", ""]


def value(rng: random.Random, depth: int = 0) -> str:
    r = rng.random()
    if r < 0.45 or (depth > 1 and r > 0.65):
        return rng.choice(SCALARS)
    if r < 0.65:
        return '"\\ud800"' if rng.random() < 0.05 else json.dumps(rng.choice(STRINGS))
    items = range(rng.randint(0, 3))
    if r < 0.83:
        return "[" + ",".join(value(rng, depth + 1) for _ in items) + "]"
    pairs = (f"{json.dumps(rng.choice(KEYS))}:{value(rng, depth + 1)}" for _ in items)
    return "{" + ",".join(pairs) + "}"


def payload(rng: random.Random, name: str) -> str:
    if rng.random() < 0.4:
        fits = rng.choice(FITTING.get(name, ["1", "-0", "2.0"]))
        return f'{{"v":{fits}}}' if name != "e_two" else f'{{"item_id":"a","quantity":{fits}}}'
    if rng.random() < 0.03:
        return rng.choice(["null", "[]", "1", '"x"', "true"])
    keys = ["v"] * 8 + ["V", "w", "item_id", "quantity", "v "]
    pairs = (
        f"{json.dumps(rng.choice(keys))}:{value(rng)}" for _ in range(rng.choice([0, 1, 1, 1, 2]))
    )
    return "{" + ",".join(pairs) + "}"


def main() -> None:
    logger.remove()
    for body in FIXED:
        add(body)
    rng = random.Random(1)
    for _ in range(3000):
        name = rng.choice(NAMES)
        sent = json.dumps(name) if rng.random() < 0.95 else rng.choice(["1", '"no"'])
        add(f'{{"event":{sent},"payload":{payload(rng, name)}}}')
    OUT.parent.mkdir(parents=True, exist_ok=True)
    rows = (json.dumps(row, separators=(",", ":")) for row in ROWS)
    OUT.write_text("[\n" + ",\n".join(rows) + "\n]\n", encoding="utf-8")


if __name__ == "__main__":
    main()
