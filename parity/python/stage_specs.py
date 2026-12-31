"""Write what Python makes of Stage Specs, good and broken, for the unit tests of the SDK's loader.

    .venv/bin/python -I python/stage_specs.py [--seed N] [--times N]

One file, stage_specs.json, the same on every run: the specs and texts below, and `times` random ones that
are made by breaking good ones. For each text: the canonical text, the hash, the page's JSON and what
`stage check` finds; or the errors, each with its path, its type and its message.

With --seed and --times it writes other and more random cases, for a longer comparison by hand: run
test/unit/stage/spec-python.test.ts on them, then `make stage-specs` again.
"""

import argparse
import copy
import json
import random
import re
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from voqalize.sdk.stage import load_spec
from voqalize.sdk.stage.check import check_spec
from voqalize.sdk.stage.gen import render_json

OUT = Path(__file__).resolve().parents[1] / "generated" / "stage_specs.json"

BASE: dict[str, Any] = {"stage": 1, "id": "shop"}
SHOW = {
    "id": "core.show",
    "verb": "show",
    "class": "look",
    "args": [{"name": "target", "doc": 'A heading, as the page writes it: "Rooms".'}],
    "say": "{show: Heading} scrolls to it.",
}
FILTER = {
    "id": "shop.filter",
    "class": "reversible",
    "args": [
        {"name": "category_path"},
        {"name": "color", "type": "array", "optional": True},
        {"name": "sort", "enum": ["price_asc", "price_desc"], "optional": True},
        {"name": "qty", "type": "integer", "default": 1},
    ],
    "claims": ["filtering the * listing"],
    "objects": ["filter", "filtro"],
    "doc": "Filter a listing.",
    "notes": ["Note 1: why it is so."],
}
SPEC = {
    "$schema": "stage.schema.json",
    **BASE,
    "languages": ["en", "es"],
    "moves": [SHOW, FILTER, {"id": "shop.checkout", "class": "confirmed"}],
}
PRICES = {
    "name": "store.prices",
    "major": 1,
    "side": "page",
    "class": "look",
    "args": [{"name": "paths", "type": "array"}],
    "output": [{"name": "path"}, {"name": "price", "type": "number"}],
    "egress": ["https://shop.example.com"],
    "deadline_ms": 3000,
}
CART = {
    "id": "cart",
    "fields": [
        {"name": "count", "type": "integer"},
        {"name": "secret", "private": True},
        {"name": "items", "type": "array", "fields": [{"name": "path"}]},
    ],
}


def spec(**more: Any) -> dict[str, Any]:
    return {**BASE, **more}


def move(**more: Any) -> dict[str, Any]:
    return spec(moves=[{"id": "a.b", "class": "look", **more}])


def arg(**more: Any) -> dict[str, Any]:
    return move(args=[{"name": "x", **more}])


def window(v: Any) -> dict[str, Any]:
    return spec(slices=[{"id": "c", "fields": [{"name": "a"}], "window": v}])


def field(**more: Any) -> dict[str, Any]:
    return spec(slices=[{"id": "c", "fields": [{"name": "a", **more}]}])


def event(**more: Any) -> dict[str, Any]:
    return spec(slices=[CART], events=[{"id": "cart.changed", "slice": "cart", **more}])


def plugin(**more: Any) -> dict[str, Any]:
    return spec(plugins=[{**PRICES, **more}])


DOCS: list[Any] = [
    SPEC,
    spec(),
    spec(**{"$schema": "elsewhere.json"}),
    spec(**{"$schema": None}),
    spec(**{"$schema": ""}),
    spec(**{"$schema": 5}),
    spec(schema_="x"),
    spec(schema_="x", **{"$schema": "y"}),
    spec(kits=[{"id": "commerce", "major": 1}]),
    spec(kits=[{"id": "watch", "major": 1}]),
    spec(kits=[{"id": "commerce", "major": 1}, {"id": "watch", "major": 1}]),
    spec(kits=[{"id": "commerce", "major": 1, "moves": ["commerce.sort"]}]),
    spec(kits=[{"id": "commerce", "major": 1, "moves": []}]),
    spec(kits=[{"id": "commerce", "major": 1, "moves": []}, {"id": "commerce", "major": 1}]),
    spec(kits=[{"id": "bank", "major": 1}]),
    spec(kits=[{"id": "commerce", "major": 2}]),
    spec(kits=[{"id": "commerce", "major": 1, "moves": ["commerce.teleport", "commerce.fly"]}]),
    spec(kits=[{"id": "commerce", "major": 1, "events": {"nope.x": {"react": "note"}}}]),
    spec(
        kits=[{"id": "commerce", "major": 1}],
        moves=[{"id": "commerce.sort", "verb": "sort", "class": "look"}],
    ),
    spec(
        kits=[{"id": "commerce", "major": 1}],
        moves=[{"id": "shop.sort", "verb": "sort", "class": "reversible"}],
    ),
    spec(kits=[{"id": "commerce", "major": 1}], moves={}),
    spec(kits=[{"id": "commerce", "major": 1}], moves=""),
    spec(kits=[{"id": "commerce", "major": 1}], moves=None),
    spec(kits=[{"id": "commerce", "major": 1}], slices=5),
    spec(kits=[{"id": "commerce", "major": 1, "cls": 1}]),
    spec(kits=[{"id": "commerce", "major": "1"}]),
    spec(kits=[{"id": "commerce", "major": "x"}]),
    spec(kits=[{"id": "commerce", "major": True}]),
    spec(kits=[]),
    spec(kits=None),
    spec(kits=""),
    spec(kits="commerce"),
    spec(kits={"id": "commerce"}),
    spec(kits=5),
    spec(kits=True),
    spec(kits=0),
    spec(
        kits=[
            {
                "id": "watch",
                "major": 1,
                "events": {"view.changed": {"react": "speak", "ask": "Help with {label}"}},
            }
        ]
    ),
    spec(
        kits=[
            {
                "id": "watch",
                "major": 1,
                "events": {"view.changed": {"react": "speak", "ask": "Help with {nope}"}},
            }
        ]
    ),
    spec(kits=[{"id": "watch", "major": 1, "events": {"view.changed": {"react": "speak"}}}]),
    spec(kits=[{"id": "watch", "major": 1, "events": {"view.changed": {"react": "loud"}}}]),
    spec(
        kits=[
            {"id": "watch", "major": 1, "events": {"view.changed": {"react": "silent", "ask": "x"}}}
        ]
    ),
    spec(kits=[{"id": "watch", "major": 1, "events": []}]),
    spec(
        kits=[{"id": "commerce", "major": 1, "moves": ["commerce.cart_add"]}],
        moves=[
            {
                "id": "commerce.cart_add",
                "class": "confirmed",
                "args": [
                    {
                        "name": "path",
                        "doc": "The item's path; it is opened first when it is not in front.",
                    },
                    {"name": "qty", "type": "integer", "default": True},
                ],
                "claims": ["adding * to your cart", "agrego * al carro", "agregando * al carro"],
                "objects": ["cart", "carro", "carrito"],
                "doc": "Add an item to the cart, once the visitor said yes. Never the checkout.",
            }
        ],
    ),
    spec(
        kits=[{"id": "commerce", "major": 1, "moves": ["commerce.cart_add"]}],
        moves=[
            {
                "id": "commerce.cart_add",
                "class": "confirmed",
                "args": [
                    {
                        "name": "path",
                        "doc": "The item's path; it is opened first when it is not in front.",
                    },
                    {"name": "qty", "type": "integer", "default": 1.0},
                ],
                "claims": ["adding * to your cart", "agrego * al carro", "agregando * al carro"],
                "objects": ["cart", "carro", "carrito"],
                "doc": "Add an item to the cart, once the visitor said yes. Never the checkout.",
            }
        ],
    ),
    spec(
        kits=[{"id": "commerce", "major": 1, "moves": ["commerce.cart_add"]}],
        moves=[
            {
                "id": "commerce.cart_add",
                "class": "confirmed",
                "args": [{"name": "path"}, {"name": "qty", "type": "integer", "default": 2}],
            }
        ],
    ),
    spec(
        kits=[{"id": "commerce", "major": 1}],
        moves=[{"id": "commerce.sort", "verb": "Sort", "class": "reversible"}],
    ),
    spec(kits=[{"id": "commerce", "major": 1}], moves=[5, {"id": "x.y", "class": "look"}]),
    # moves
    move(verb="Show"),
    move(verb="s"),
    move(verb="show_it"),
    move(verb="show2"),
    move(verb="core.show"),
    move(verb="averyveryverylongverb"),
    move(verb=""),
    move(verb=None),
    move(verb=5),
    move(verb=True),
    move(verb="name"),
    move(verb="function"),
    move(verb="arguments"),
    move(verb="parameters"),
    move(verb="show", args=[{"name": x} for x in "abcde"]),
    move(args=[{"name": x} for x in "abcde"]),
    move(args=[{"name": x} for x in "abcdefghijklm"]),
    move(verb="show", args=[{"name": "a", "type": "array"}]),
    move(args=[{"name": "a"}, {"name": "a"}]),
    move(verb="add", **{"class": "confirmed"}),
    move(**{"class": "commit"}),
    move(**{"class": "Look"}),
    move(**{"class": " look"}),
    move(**{"class": 5}),
    move(surprise=1),
    move(Id="x"),
    spec(moves=[{"id": "a.b", "cls": "look"}]),
    spec(moves=[{"id": "a.b", "cls": "look", "class": "navigate"}]),
    spec(moves=[{"id": "a.b"}]),
    spec(moves=[{"id": "A.b", "class": "look"}]),
    spec(moves=[{"id": "a..b", "class": "look"}]),
    spec(moves=[{"id": "a.b\n", "class": "look"}]),
    move(claims=["opening the * calendar"]),
    move(claims=["*"]),
    move(claims=["opening *"]),
    move(claims=[""]),
    move(objects=["room"]),
    move(objects=["..."]),
    move(objects=[""]),
    move(claims="ab"),
    move(claims={"ab": 1}),
    move(claims=None),
    move(claims=[1]),
    move(claims=[]),
    spec(moves=[SHOW, SHOW]),
    spec(moves=[SHOW, {**SHOW, "id": "core.show2"}]),
    spec(moves=[SHOW, {"id": "core.show", "class": "look"}]),
    spec(
        moves=[{**SHOW, "verb": "Show"}, {**SHOW, "id": "x.y", "verb": "name"}],
        slices=[{"id": "X", "fields": []}],
    ),
    spec(moves=None),
    spec(moves=5),
    spec(languages="en"),
    spec(languages=["en", 5]),
    # args
    arg(optional="true"),
    arg(optional=1),
    arg(optional="yes"),
    arg(optional="TRUE"),
    arg(optional="off"),
    arg(optional=2),
    arg(optional=1.0),
    arg(optional=0.0),
    arg(optional=1.5),
    arg(optional=None),
    arg(optional=" true "),
    arg(optional=""),
    arg(optional=[]),
    arg(doc=5),
    arg(doc=None),
    arg(doc="x"),
    arg(doc="Tamaño — ñ 日本   \x7f \x01"),
    arg(default=1),
    arg(default=1.0),
    arg(default=True),
    arg(default=False),
    arg(default=0),
    arg(default="1"),
    arg(default=[1]),
    arg(default={}),
    arg(default=1e400),
    arg(default=-1e400),
    arg(default=float("nan")),
    arg(default=-0.0),
    arg(default=1.5e300),
    arg(default=1e16),
    arg(default=1e-7),
    arg(default=0.1),
    arg(default=123456789.125),
    arg(default=""),
    arg(default="x", optional=True),
    arg(default=None, optional=True),
    arg(type="integer", enum=["1"]),
    arg(enum=[]),
    arg(enum=None),
    arg(items=None),
    arg(items={}),
    arg(type="array", items={"type": "integer"}),
    arg(items={"type": "integer"}),
    arg(type="array", items={"type": "integer", "x": 1}),
    arg(type="array", items={"enum": ["a"]}),
    arg(type="array", items={"type": "array"}),
    arg(type="object"),
    arg(type="String"),
    arg(name="from"),
    arg(name="X"),
    arg(name="a b"),
    arg(name=""),
    # slices and fields
    window("5"),
    window(" 5 "),
    window("5.0"),
    window("5.00"),
    window("5."),
    window(".5"),
    window("5.5"),
    window("+5"),
    window("-5"),
    window("0x5"),
    window("1_0"),
    window("1__0"),
    window("_1"),
    window("1_"),
    window("５"),
    window("٥"),
    window(" 5"),
    window("　5"),
    window("\x1c5"),
    window("5e0"),
    window("5_0.0"),
    window("05"),
    window("-0"),
    window(5.0),
    window(5.5),
    window(True),
    window(False),
    window(None),
    window(1e300),
    window(float("nan")),
    window(float("inf")),
    window(10**30),
    window(0),
    window(1),
    window(100),
    window(101),
    window(20),
    window([]),
    field(type="object"),
    field(type="object", fields=[]),
    field(type="object", fields=[{"name": "b"}]),
    field(type="array", fields=[{"name": "b"}]),
    field(type="string", fields=[{"name": "b"}]),
    field(type="array", fields=[{"name": "b"}], items={"type": "integer"}),
    field(items={"type": "integer"}),
    field(type="integer", enum=["a"]),
    field(type="object", fields=[{"name": "b"}, {"name": "b"}]),
    field(type="object", fields=[{"name": "b", "type": "object"}]),
    field(private="yes"),
    spec(slices=[{"id": "c", "fields": [{"name": "a"}, {"name": "a"}]}]),
    spec(slices=[{"id": "c", "fields": []}]),
    spec(slices=[{"id": "c"}]),
    spec(slices=[{"id": "c", "fields": [{"name": "a"}]}, {"id": "c", "fields": [{"name": "b"}]}]),
    # events
    event(),
    event(op="set"),
    event(op="Merge"),
    event(op=None),
    event(note="{by} changed the cart: {count} items"),
    event(note="{by} saw {secret}"),
    event(note="{by} saw {items}"),
    event(note="{by} saw {nope}"),
    event(note="{{count}} and {Count}"),
    event(note="{by{}}"),
    event(note="{count{nope}}"),
    event(note="{count{items}}"),
    event(react="speak", ask="{by{count}}"),
    event(react="speak"),
    event(react="speak", ask="  "),
    event(react="speak", ask="Offer help with {count}"),
    event(react="silent", ask="x"),
    event(ask="x"),
    event(react="loud"),
    spec(events=[{"id": "e.x", "slice": "nope"}]),
    spec(slices=[CART], events=[{"id": "e.x", "slice": "cart"}, {"id": "e.x", "slice": "cart"}]),
    spec(
        slices=[{"id": "v", "fields": [{"name": "p", "private": True}]}],
        events=[{"id": "e.x", "slice": "v", "note": "{p}"}],
    ),
    # plugins
    plugin(),
    plugin(**{"class": "confirmed"}),
    plugin(side="brain", egress=[], deadline_ms=20),
    plugin(side="brain", egress=[], **{"class": "reversible"}),
    plugin(side="brain", deadline_ms=20),
    plugin(deadline_ms=9000),
    plugin(side="brain", egress=[], deadline_ms=50),
    plugin(egress=["http://shop.example.com"]),
    plugin(egress=["https://shop.example.com/graphql"]),
    plugin(egress=["https://a.b:8080"]),
    plugin(egress=["https://a.b:٨٠"]),
    plugin(egress=["https://a.b\n"]),
    plugin(deadline_ms="5"),
    plugin(deadline_ms=5.0),
    plugin(deadline_ms=0),
    plugin(deadline_ms=5000),
    plugin(major="2"),
    plugin(major=9.2e18),
    plugin(major=-1.0),
    plugin(cls="look", **{"class": "look"}),
    plugin(side="cloud"),
    plugin(pii="no"),
    plugin(pii=True),
    spec(plugins=[PRICES, PRICES]),
    {k: v for k, v in PRICES.items() if k != "deadline_ms"} | {"stage": 1},
    # the document
    {**BASE, "stage": "1"},
    {**BASE, "stage": 1.0},
    {**BASE, "stage": True},
    {**BASE, "stage": 2},
    {**BASE, "stage": None},
    {"id": "shop"},
    {"stage": 1},
    {**BASE, "id": 5},
    {**BASE, "id": "x\n"},
    {**BASE, "id": "Shop"},
    [],
    5,
    "x",
    None,
]

TEXTS: list[str] = [
    '{"stage":1,"id":"shop","id":"other"}',
    '{"stage":1,"id":"sh\\ud800op"}',
    '{"stage":1,"id":"shop","languages":["\\udc00"]}',
    '{"stage":1,"id":"shop","languages":["\\ud83d\\ude00"]}',
    '{"stage":1,"id":"shop","languages":["\\ud83d\\u0041"]}',
    '{"stage":1,"id":"shop"} ',
    '{"stage":1,"id":"shop",}',
    '{"stage":1,"id":"shop","languages":["a\\u0000"]}',
    '{"stage":1,"id":"shop","moves":[{"id":"a.b","class":"look","args":[{"name":"x","default":-0}]}]}',
    '{"stage":1,"id":"shop","moves":[{"id":"a.b","class":"look","args":[{"name":"x","default":1E2}]}]}',
    '{"stage":1,"id":"shop","moves":[{"id":"a.b","class":"look","args":[{"name":"x","default":1.50}]}]}',
    '{"stage":1,"id":"shop","moves":[{"id":"a.b","class":"look","args":[{"name":"x","default":-Infinity}]}]}',
    '{"stage":1,"id":"shop","slices":[{"id":"c","fields":[{"name":"a"}],"window":2E1}]}',
    '{"stage":1,"id":"shop","moves":[{"id":"a.b","class":"look","claims":["a"],"claims":[]}]}',
    '{"stage":1,"id":"shop"}{}',
    "",
    *(json.dumps(spec(languages=[]))[:-2] + "[" * n + "]" * n + "]}" for n in (197, 198, 199, 200)),
    *(
        '{"stage":1,"id":"shop","moves":[{"id":"a.b","class":"look","args":[{"name":"x","default":'
        + n
        + "}]}]}"
        for n in (
            "9" * 4300,
            "-" + "9" * 4300,
            "9" * 4301,
            "1" * 400 + ".5",
            "9007199254740993",
            "9007199254740993.0",
            "123e-2",
            "1e23",
            "5e-324",
            "0.0001",
            "0.00001",
            "9999999999999998.0",
            "00",
            "-",
            "1.",
            ".5",
            "+1",
            "1e",
            "Infinity",
            "NaN",
            "nan",
            "tru",
        )
    ),
    *(
        json.dumps({**BASE, "kits": [{"id": "commerce", "major": n}]})
        for n in (
            "9" * 4300,
            "9" * 4301,
            "0" * 4301,
            " \u00a07\u3000",
            "7\ufeff",
            "--1",
            "1.0.0",
            2**70,
            True,
            "9223372036854775808",
        )
    ),
]


# ── Random ones ───────────────────────────────────────────────────────────────

GOOD: list[Any] = [
    SPEC,
    spec(kits=[{"id": "commerce", "major": 1, "moves": ["commerce.sort", "commerce.cart_add"]}]),
    spec(kits=[{"id": "watch", "major": 1, "events": {"view.changed": {"react": "speak", "ask": "Help with {label}"}}}]),
    spec(slices=[CART], events=[{"id": "cart.changed", "slice": "cart", "note": "{by} has {count}"}]),
    spec(slices=[CART], events=[{"id": "cart.left", "slice": "cart", "op": "clear", "react": "speak", "ask": "Ask about {count}"}]),
    plugin(),
    spec(plugins=[{**PRICES, "side": "brain", "egress": [], "deadline_ms": 20}]),
    move(verb="ring", args=[{"name": "a", "enum": ["x", "y"]}, {"name": "b", "optional": True}], say="{ring: x | b} rings it."),
]  # fmt: skip
ODD: list[Any] = [
    None, True, False, 0, 1, 2, -1, 1.0, 0.0, 1.5, -0.0, 20, 100, 101, 5001, 2**53 + 1, 2**63, -(2**63) - 1, 2**64, 10**25,
    1e16, 1e-7, 1e22, 9.3e18, float("nan"), float("inf"), float("-inf"),
    "", " ", "x", "X", "1", " 7 ", "1.0", "+3", "1_0", "yes", "off", "show", "name", "tool", "look", "confirmed", "string",
    "integer", "number", "array", "object", "speak", "silent", "set", "clear", "page", "brain", "cart", "commerce", "a.b",
    "core.show", "cart.changed", "commerce.sort", "{by}", "{count}", "{nope}", "{{count}}", "{show: Rooms}", "* now", "adding * now",
    "https://a.example", "https://a.example/x", "it's", 'say "x"', "it's \"x\"", "Tama\u00f1o \U0001f6d2", "\ufe0f", "\x7f\u2028",
    "l\u00ednea\nnueva", [], {}, [1], ["x"], ["x", "x"], [None], [[]], {"id": "cart"}, {"name": "x"}, {"type": "integer"},
]  # fmt: skip
KEYS = [
    "$schema",
    "schema_",
    "stage",
    "id",
    "languages",
    "kits",
    "moves",
    "slices",
    "events",
    "plugins",
    "verb",
    "class",
    "cls",
    "args",
    "say",
    "claims",
    "objects",
    "doc",
    "notes",
    "name",
    "type",
    "items",
    "enum",
    "optional",
    "default",
    "fields",
    "private",
    "window",
    "slice",
    "op",
    "note",
    "react",
    "ask",
    "major",
    "side",
    "output",
    "egress",
    "deadline_ms",
    "pii",
    "1",
    "__proto__",
    "ñ",
]


def places(value: Any) -> list[tuple[Any, Any]]:
    """Every (holder, key) in a document."""
    out: list[tuple[Any, Any]] = []
    for key in (
        list(value)
        if isinstance(value, dict)
        else range(len(value))
        if isinstance(value, list)
        else ()
    ):
        out += [(value, key), *places(value[key])]
    return out


def broken(rng: random.Random) -> str:
    """A good spec with one to three things changed; one in ten is broken as text."""
    doc = copy.deepcopy(rng.choice(GOOD))
    for _ in range(rng.choice((1, 1, 1, 2, 3))):
        found = places(doc)
        if not found:
            break
        holder, key = rng.choice(found)
        how = rng.randrange(8)
        if how < 4:
            holder[key] = copy.deepcopy(rng.choice(ODD))
        elif how == 4:
            del holder[key]
        elif isinstance(holder, list):
            if how == 5:
                holder.append(copy.deepcopy(holder[key]))
            else:
                rng.shuffle(holder)
        elif how == 5:
            other, there = rng.choice(found)
            holder[key] = copy.deepcopy(other[there])
        else:
            holder[rng.choice(KEYS)] = copy.deepcopy(rng.choice(ODD))
    text = json.dumps(doc, ensure_ascii=rng.random() < 0.5, indent=rng.choice((None, None, 1)))
    if rng.random() < 0.1:
        at = rng.randrange(1, len(text))
        text = (
            text[:at]
            + rng.choice(("", "", ",", "}", "]", '"', "\\", "0", ":", "\t", "\\ud83d"))
            + text[at + rng.randrange(3) :]
        )
    return text


# ── What Python makes of them ─────────────────────────────────────────────────


def errors(e: ValidationError) -> list[dict[str, Any]]:
    return [
        {
            "loc": [str(x) for x in err["loc"]],
            "type": err["type"],
            "msg": err["msg"].removeprefix("Value error, "),
        }
        for err in e.errors()
    ]


def result(text: str) -> dict[str, Any]:
    try:
        s = load_spec(text)
    except ValidationError as e:
        return {"errors": errors(e)}
    except TypeError:
        # A list that is no list, beside a kit: `list(5)` in Python's own code.
        return {"errors": None}
    return {
        "canonical": s.canonical(),
        "sha256": s.sha256,
        "page": render_json(s),
        "check": [str(f) for f in check_spec(s)],
    }


def is_settled(text: str) -> bool:
    """False when Python itself has no one answer: of two unknown names in an event's note, it says the one
    that comes first in a set."""
    return len(set(re.findall(r"\{(?!by\}|count\}|label\})[a-z]\w*\}", text))) < 2


def main() -> None:
    ap = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    ap.add_argument("--seed", type=int, default=18)
    ap.add_argument("--times", type=int, default=2000)
    args = ap.parse_args()
    rng = random.Random(args.seed)
    texts = [
        json.dumps(d, ensure_ascii=False, allow_nan=True) for d in DOCS if isinstance(d, dict)
    ] + TEXTS
    made = [t for t in (broken(rng) for _ in range(args.times)) if is_settled(t)]
    cases = [
        {"text": t, "python": result(t)} for t in [*texts, *made] if t.lstrip().startswith("{")
    ]
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(json.dumps({"seed": args.seed, "cases": cases}, indent=1) + "\n")
    good = sum("canonical" in c["python"] for c in cases)
    print(f"{len(cases)} specs, {good} of them good")


if __name__ == "__main__":
    main()
