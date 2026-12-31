"""Write tool_output.json: the two texts of a function call that Python's OpenAIBrain reads and writes.

    .venv/bin/python -I python/tool_output.py

For test/unit/openai-tool-text.test.ts, which has a twin of every value here. The same on every run.

- `outputs`: by name, the text of a tool's result (`_portable.output`), or the error that it raises. (After
  voqalize-go, testdata/tool_output/gen.py.)
- `floats`: [the 16 hex digits of the double, its text].
- `arguments`: [the text that the model wrote, what `_portable.arguments` reads as JSON text, its error]. One of
  the last two is null.
"""

from __future__ import annotations

import json
import math
import random
import struct
import sys
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]  # parity/
sys.path.insert(0, str(ROOT / "python"))

from cases_runner import source
from voqalize.sdk._portable import arguments, output

OUT = ROOT / "generated" / "tool_output.json"
rng = random.Random(20261231)


@dataclass
class Row:
    name: str
    price: float | None = None


class Spelled:
    def __str__(self) -> str:
        return "as it says"


def nested(levels: int) -> Any:
    value: Any = 1
    for _ in range(levels):
        value = [value]
    return value


def circle() -> Any:
    value: dict[str, Any] = {"a": 1}
    value["self"] = [value]
    return value


SHARED = {"q": 1}
AT = datetime(2026, 1, 2, 3, 4, 5, tzinfo=UTC)

RESULTS: dict[str, Any] = {
    "text": 'héllo <b>&\x1f\x7f/"\\ 😀\b\f\n\r\t\u2028\u2029\x00',
    "empty_text": "",
    "whole": 3,
    "negative": -3,
    "largest_safe": 9007199254740991,
    "minus_zero": -0.0,
    "bigint": 2**70,
    "nan": math.nan,
    "infinity": math.inf,
    "minus_infinity": -math.inf,
    "none": None,
    "true": True,
    "false": False,
    "list": [1, 2.5, None, "x", math.nan, [], {}],
    "object": {"b": None, "a": [1.5, None], "é\n": {"z": 1, "y": -math.inf}},
    "objects_of_a_class": [Row("tea", 2.5), Row("milk")],
    "map": {"a": 1, None: 2, True: 3, 7: 4, 1.5: 5, math.nan: 6, -math.inf: 7, AT: 8},
    "map_of_numbers": {
        1.5e-6: 1,
        -2.5: 2,
        math.inf: 3,
        1.5e300: 4,
        123456.789: 5,
        2**70: 6,
        1e-5: 7,
    },
    "set": {3},
    "iterator": (i for i in range(3)),
    "bytes": "é ☕".encode(),
    "bytes_with_a_mark": "\ufeffa".encode(),
    "bytes_no_text": b"ab\xff",
    "date": AT,
    "date_with_milliseconds": AT.replace(microsecond=678000),
    "date_as_part": {"at": [AT]},
    "exception": ValueError("boom"),
    "spelled": Spelled(),
    "shared": [SHARED, SHARED],
    "circle": circle(),
    "levels_253": nested(253),
    "levels_254": nested(254),
    "levels_100000": nested(100_000),
    "half_an_emoji": "a😀\ud83d",
    "other_half_in_a_name": {"\ude00": 1},
    "two_halves": "ab\ude00\ud83dc",
}


def floats() -> list[float]:
    values = [
        0.1,
        1e-4,
        1e-5,
        9.999e-6,
        1.5e-6,
        1e-6,
        9.9e-7,
        1e-7,
        5e-324,
        1e-310,
        1 / 3,
        123456.789,
    ]
    values += [1e21, 1.5e21, 1.7976931348623157e308, 1e100, 4503599627370495.5]
    for _ in range(1500):
        values.append(rng.choice([1, -1]) * rng.random() * 10 ** rng.uniform(-320, 308))
    for _ in range(1500):
        values.append(rng.choice([1, -1]) * rng.random() * 10 ** rng.uniform(-9, 4))
    # A whole number below 1e21 is an int in Python, for JavaScript cannot tell: `outputs` has those.
    return [v for v in values if v % 1 or abs(v) >= 1e21]


BY_HAND = [
    None, "", "{}", " {} ", "[1]", "null", "3", '"text"', "it's", '["it\'s"]', '"\\ud800"', "-Infinity",
    '{"a": 1, "a": 2, "b": 3}', '{"a": NaN, "b": [-Infinity, Infinity]}', '{"a": "\\ud800"}', '{"a": "\x7f\u2028"}',
    '{"__proto__": {"x": 1}, "constructor": 2}', '{"a": 1e5, "b": -0.0, "c": 1E-2, "d": 1.50}', '{"": ""}',
    "nul", "\ufeff{}", "{} x", "{}}", "[]]", '"a" "b"', "1 2", " ", "\n\n x", "é{", "'", "{'a': 1}", "{a: 1}",
    '{"a": 1,}', "[1,]", "[1,,2]", '{"a" 1}', '{"a": 1 "b"', '{"a": 1, b}', '{"a": 1,\n  }', '{"a": 1; "b": 2}',
    "{", "[", '{"a"', '{"a":', '{"a": 1', '{"a": 1,', "[1,", "[1 2", "[1}", '{"a": 1]', "{]", "[}", ",", ":",
    '"abc', '{"a": "b', '{"a": "b\\', '{"a": "\\"', '{"a": "\n"}', '{"a": "x\ty"}', '{"a": "\\x"}', '{"a": "\\\n"}',
    '{"a": "\\u12"}', '{"a": "\\u12', '{"a": "\\u1234', '{"a": "\\u12G4"}', '{"a": "\\ud800\\u12"}',
    '{"a": "\\ud83d\\ude00", 1}', '{"a": 01}', '{"a": 1.}', '{"a": 1e}', '{"a": .5}', '{"a": +1}', '{"a": -}',
    '{"a": -01}', '{"a": tru}', '{"a": True}', '{"a": undefined}', '{"a": -Infinit}', '{"a": nan}', '{"😀": \n x}',
    '{"a": /* why */ 1}', '{"a": 1} // why', "\x0b{}", "\xa0{}", '{"a":\xa01}',
    '{"a": ' + "1" * 4300 + ", x}", '{"a": ' + "1" * 4301 + "}", '{"a": [-' + "1" * 4400 + ', "b}', "1" * 5000,
    '{"a": ' + "1" * 4301 + ".5}", '{"b": x, "a": ' + "1" * 4301 + "}", "[" * 2100 + "x",
]  # fmt: skip


def spoiled() -> list[str]:
    """Good texts with a piece taken out, doubled or put in, or cut off."""
    good = [
        '{"section": "pricing", "n": [1, -2.5e3, {"deep": null}], "ok": true}',
        '{"q": "caf\\u00e9 \\"at\\" 5 \\ud83d\\ude00",\n "tags": ["a", "b"], "none": {}}',
        '{"नाम": "चाय 😀", "x": [[], [false, NaN]]}',
    ]
    pieces = [
        '"',
        "\\",
        ",",
        ":",
        "{",
        "}",
        "[",
        "]",
        " ",
        "\n",
        "1",
        "-",
        "e",
        "\\u",
        "x",
        "😀",
        "null",
    ]
    out: list[str] = []
    while len(out) < 1500:
        text = rng.choice(good)
        for _ in range(rng.choice([1, 1, 2, 3])):
            at = rng.randrange(len(text) + 1)
            match rng.randrange(3):
                case 0:
                    text = text[:at] + text[at + rng.randint(1, 3) :]
                case 1:
                    text = text[:at] + rng.choice(pieces) + text[at:]
                case _:
                    text = text[:at] if rng.random() < 0.3 else text[:at] + text[max(0, at - 2) :]
        out.append(text)
    return out


def tried[T](run: Callable[[], T]) -> tuple[T | None, str | None]:
    try:
        return run(), None
    except Exception as error:
        return None, str(error)


def main() -> int:
    outputs: dict[str, Any] = {}
    for name, value in RESULTS.items():
        text, error = tried(lambda value=value: output({"result": value}))
        outputs[name] = {"text": text} if error is None else {"error": error}
    outputs["a_failure"] = {"text": output({"error": "boom é <x>"})}
    read = [
        [text, *tried(lambda text=text: json.dumps(arguments(text)))]
        for text in BY_HAND + spoiled()
    ]
    doc = {
        "source": source(),
        "outputs": outputs,
        "floats": [[struct.pack(">d", v).hex(), output({"v": v})[5:-1]] for v in floats()],
        "arguments": read,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    # With escapes: some of the texts are half an emoji.
    OUT.write_text(json.dumps(doc, indent=1) + "\n")
    wrong = sum(error is not None for *_, error in read)
    print(
        f"wrote {OUT.relative_to(ROOT)}: {len(outputs)} outputs, {len(read)} arguments, {wrong} of them wrong"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
