"""Write app_events/strict.json: what the pinned Python SDK's AppEvents.parse returns for about 3,000 messages.

Pydantic takes "5" for 5 unless it is told to be strict. Node follows the schema strictly, which is an
approved difference (surface.yaml). So the models here are strict, and Node must return the same as they do.

A JavaScript number does not say whether it was written 2 or 2.0, so a float that is whole is given to
Python as an int. Left out are messages with numbers that JavaScript cannot hold, or has no JSON for:
whole ones past 2^53, NaN and the infinities. test/app-events-table.test.ts has cases for those.

    .venv/bin/python python/app_events_gen.py
"""

from __future__ import annotations

import json
import math
import random
from pathlib import Path
from typing import Annotated, Any

from loguru import logger
from pydantic import BaseModel, ConfigDict, Strict

from voqalize.sdk.app_events import AppEvent, AppEvents
from voqalize.sdk.events import RTVIMessage
from voqalize.sdk.wire import RTVIType

OUT = Path(__file__).resolve().parents[1] / "generated" / "app_events" / "strict.json"
STRICT = ConfigDict(strict=True)
MOST = 2**53 - 1

Int = Annotated[int, Strict()]


class Inner(BaseModel):
    """A plain model: a field it does not have is ignored."""

    x: Int


class InnerF(AppEvent):
    """An event inside an event: a field it does not have is refused."""

    x: Int


FIELDS: dict[str, Any] = {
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
}


def model(name: str, kind: Any, default: Any) -> type[AppEvent]:
    body: dict[str, Any] = {"__annotations__": {"v": kind}, "__module__": __name__}
    body["model_config"] = STRICT
    if default is not ...:
        body["v"] = default
    return type(AppEvent)(name, (AppEvent,), body, name=name)


class Two(AppEvent, name="e_two"):
    model_config = STRICT
    item_id: str
    quantity: int


EVENTS = AppEvents(*(model(name, *field) for name, field in FIELDS.items()), Two)
NAMES = [*FIELDS, "e_two"]


def as_javascript(value: Any) -> Any:
    """The value with whole floats as ints. Raises OverflowError for what JavaScript cannot hold."""
    if isinstance(value, dict):
        return {key: as_javascript(item) for key, item in value.items()}
    if isinstance(value, list):
        return [as_javascript(item) for item in value]
    if isinstance(value, float):
        if not math.isfinite(value):
            raise OverflowError
        return int(value) if value.is_integer() and abs(value) <= MOST else value
    if isinstance(value, int) and not isinstance(value, bool) and abs(value) > MOST:
        raise OverflowError
    return value


ROWS: list[dict[str, Any]] = []


def add(body: str) -> None:
    try:
        data = as_javascript(json.loads(body))
    except OverflowError:
        return
    event = EVENTS.parse(RTVIMessage(type=RTVIType.UI_EVENT, data=data))
    ROWS.append(
        {
            "data": body,
            "event": event
            and {"event": event.__voqal_event__, "payload": event.model_dump(mode="json")},
        }
    )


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
