"""Write what Python does with text, for the unit tests of the SDK's text rules.

    .venv/bin/python -I python/text_rules.py [--seed N] [--times N]

Three files, the same on every run:
- callguard.json: the guard against a function call that the model wrote as text
- pyunicode.json: what Python takes for a space, a word character, a letter, a digit; casefold, strip, split
- text_rules.json: Stage's labels and promises, format_map, and str, repr and ascii of JSON values

Positions count code points. With --seed and --times it writes other and more random cases, for a longer
comparison by hand: run the tests on them, then `make text-rules` again.
"""

import argparse
import contextlib
import json
import random
import re
import resource
import unicodedata
from collections.abc import Callable, Iterable
from pathlib import Path

from voqalize.sdk.stage import fold, match_label
from voqalize.sdk.stage.labels import tokens
from voqalize.sdk.stage.promises import (
    _ES_VERBS,
    _IF,
    _LEADS,
    _NOT,
    _SI_IF,
    claim_in,
    promise_in,
)
from voqalize.sdk.stage.state import _Blank
from voqalize.sdk.voice import _SPOKEN_CALL, _looks_like_call, _tail_start, _Unit

GENERATED = Path(__file__).resolve().parents[1] / "generated"
CODE_POINTS = 0x110000

# ─── The guard ───────────────────────────────────────────────────────────────

# fmt: off
OPENINGS = [
    "", " ", "\x1c", "{", "{s", "{show", "{show:", "{show: Rooms} Here they are.", "```", "``",
    "`", "tool", "Tool_call", "TOOL_CODE x", "certain_tool_call", "functions.x", "functions",
    "Default", "default_api", "DEFAULT_API:x", "print(default_api", "print(", '{"name": "x"}',
    "{'tool': 1}", '{"nam', '{"name', '{"name"', "[{'args':", "<tool_call>", "read_screen(",
    "open it", "Hello there", "\u3000\u2003 {name: x", "{ \t\n\r name: x", "{\u3000name:", "[[[",
    "'''", '"name"', "<name:", "<a_b", "{n2:", "{9:", "\u017ftool", "function\u017f.x", "\u212aey",
    "\u0130tool", "\u0131", "\ufb01le", "\ufb00unction_call", "\u1e9e", "N\u0131ce", "{\u13a0",
    "{\U0001f642", "\ufeff{name:", "\x85{name:",
    "{" + "a" * 100, "{" + "a" * 100 + ":", "{" + "a" * 100 + "_", "{" + " " * 100 + "name:",
]
MIDDLES = [
    "``` x", "<TOOL_CALL", "<tooL_code", "<function_cal", "<funct\u0130on_call",
    "certain_tool_call",
    "xcertain_tool_call", "\u00e9certain_tool_call", "e\u0301certain_tool_call", "2default_api:",
    "\u0939\u093fdefault_api:", "\U0001d400default_api:", "\U0001f642default_api:",
    "\u00b2default_api:",
    "_default_api.", "-default_api.x", "default_api", "default_ap\u0131:", "DEFAULT_AP\u0130.",
    '{"name": 1}', "{  'Arguments' :", '{\u3000"tool" :', "{\"tool' :", '{"toolx":', "{ name:",
    '{"\u017f":', '{"arg\u017f":', '{"act\u0131on":', '{"parameter":', '{"call"\x85:',
    '{"CALL"\x1c:', '{"args"', "default", "certain_", "`", '{"na', "{", "<tool", '{  "na',
    '{"name"  ', "{'tool' ", '{"toolx"', '{"\u212aall', '{"\u017f', '{"\u0130', '{"act\u0131',
    '{"a\u212ag', "<TOOL_C", "\ufeff{",
    "c", "C", "d", "D", "dubai `", "``", "{" + " " * 70 + '"na', "{" + " " * 59 + '"na',
    "a" * 80 + "default", "{" + "\U0001f642" * 70, "\U0001f642" * 40 + "default",
    "\ufeffdefault_api:",
]
WORDS = [
    "name", "tool_call", "default_api", "default_api:", "certain_tool_call", "function", "args",
    "```", "<tool_code", '{"', "{'", "default", "certain", '{"name":', "action", "The ", ". ",
    "functions.",
]
LETTERS = [
    *list("{[<\"' \t\n:._`(abcdefilmnoprstuwy_AN0CD"),
    "\u0130", "\u0131", "\u017f", "\u212a", "\ufb01", "\u00df", "\u3000", "\x85", "\x1c", "\ufeff",
    "\u00e9", "\u0301", "\u0660", "\u4e00", "\u0926", "\u093f", "\U0001f642", "\U0001d400",
]
# fmt: on


def call_text(rng: random.Random) -> str:
    parts = []
    for _ in range(rng.randint(0, 6)):
        if rng.random() < 0.4:
            word = rng.choice(WORDS)
            if rng.random() < 0.5:
                word = word[: rng.randint(1, len(word))]
            parts.append(word.upper() if rng.random() < 0.3 else word)
        else:
            parts.append("".join(rng.choice(LETTERS) for _ in range(rng.randint(1, 3))))
    return "".join(parts)


def unit(pieces: list[str], malformed: bool) -> dict:
    speech = _Unit(content=None)
    out = [[speech.release(piece), speech.leaked] for piece in pieces]
    out.append([speech.settle(malformed=malformed), speech.leaked])
    return {"pieces": pieces, "malformed": malformed, "out": out, "said": speech.said}


def callguard(rng: random.Random, times: int) -> dict:
    texts = [*OPENINGS, *MIDDLES, *(f"Of course. {each}" for each in MIDDLES)]
    texts += [call_text(rng) for _ in range(2500 * times)]
    positions = []
    for text in texts:
        for start in sorted({0, len(text), rng.randint(0, len(text)), rng.randint(0, len(text))}):
            hit = _SPOKEN_CALL.search(text, start)
            positions.append([text, start, hit and hit.start(), _tail_start(text, start)])
    units = [unit(list(text), False) for text in texts[: len(OPENINGS) + 2 * len(MIDDLES)]]
    for text in texts:
        cuts = sorted(rng.randint(0, len(text)) for _ in range(rng.randint(0, 4)))
        pieces = [text[a:b] for a, b in zip([0, *cuts], [*cuts, len(text)], strict=True)]
        units.append(unit(pieces, rng.random() < 0.2))
    return {
        "openings": [[t, _looks_like_call(t)] for t in texts],
        "positions": positions,
        "units": units,
    }


# ─── Characters ──────────────────────────────────────────────────────────────

# fmt: off
#: Scripts whose folding or composing is hard, Python's spaces, and what is unassigned or private.
RANGES = [
    (0x20, 0x7E), (0x1C, 0x1F), (0x85, 0x85), (0xA0, 0x17F), (0x1C4, 0x1CC),
    (0x300, 0x36F), (0x370, 0x3FF), (0x400, 0x45F), (0x591, 0x5C7), (0x610, 0x61A),
    (0x900, 0x97F), (0x9BC, 0x9D7), (0xB3C, 0xB57), (0xB80, 0xBFF), (0xCBC, 0xCD6),
    (0xD3E, 0xD57), (0xDCA, 0xDDF), (0xE30, 0xE4E), (0xF40, 0xF8F), (0x1000, 0x102F),
    (0x1100, 0x1112), (0x1161, 0x1175), (0x11A8, 0x11C2), (0x13A0, 0x13FD),
    (0x1B00, 0x1B44), (0x1E00, 0x1FFF), (0x2000, 0x2069), (0x2100, 0x2183),
    (0x2460, 0x24FF), (0x3000, 0x3003), (0x3040, 0x30FF), (0x3131, 0x318E),
    (0x3300, 0x33FF), (0xAB70, 0xABBF), (0xAC00, 0xAC40), (0xD7A0, 0xD7A3),
    (0xF900, 0xF90F), (0xFB00, 0xFB4F), (0xFDFA, 0xFDFB), (0xFEFF, 0xFEFF),
    (0xFF01, 0xFF9F), (0x11099, 0x110AB), (0x1112E, 0x11134), (0x1D15E, 0x1D164),
    (0x1D400, 0x1D40F), (0x1F3FB, 0x1F3FF), (0x2F800, 0x2F80F), (0xE000, 0xE002),
    (0xFFFE, 0xFFFF), (0xE0001, 0xE0001), (0xD83D, 0xD83D),
]
# fmt: on
POOL = [
    chr(cp)
    for low, high in RANGES
    for cp in range(low, high + 1)
    if unicodedata.category(chr(cp)) != "Cn" or cp > 0xFFFD
]
#: Letters whose fold is not their lower case.
SPECIAL = "Stra\u00dfe \u01c5emal \u0130stanbul \u03a3\u0391\u03a3 \u0391\u03a3 \u0149 \u01f0 \u1fb3 \ufb03 \u1e9e"
# fmt: off
HANDPICKED = [
    "", "EL CHALT\u00c9N", "\u00d1u\u00f1oa\u2019s", "\u0939\u093f\u0902\u0926\u0940",
    "\uff32\uff2f\uff2f\uff2d",
    SPECIAL,
    "e\u0301\u0327 a\u0328\u0301 \u1e9b\u0323 q\u0307\u0323",
    "\u0f73\u0f75\u0f81 \u0f71\u0f72\u0f74",
    "\U0001d15e\U0001d15f \U0001d160", "\u0b47\u0b3e \u0b47\u0b57 \u0dd9\u0dcf\u0dca",
    "\u1100\u1161\u11a8 \uac00\u11a8", "\u30ac \u304c \u304b\u3099 \uff76\uff9e \uff8a\uff9f",
    "\u3000 \u00a0\u2028\u2029\x1c\x1d\x1e\x1f\x85\u180e\u200b\ufeff",
    "\u0ba4\u0bae\u0bbf\u0bb4\u0bcd",
    "\u2460\u3392\u33c4 \ufdfa \u2126\u212b \U0001d400", "\u13a0\uab70\u13f8 \u0131I\u0130i",
]
# fmt: on


def pool_text(rng: random.Random, longest: int = 12) -> str:
    text = ""
    for _ in range(rng.randint(1, longest)):
        text += rng.choice(POOL if rng.random() < 0.7 else SPECIAL)
    return text


def runs(accepts: Callable[[str], object]) -> list[int]:
    """Where the answer changes over all code points: first yes, first no, and so on."""
    out, last = [], False
    for cp in range(CODE_POINTS):
        if bool(accepts(chr(cp))) != last:
            out.append(cp)
            last = not last
    return out


def pyunicode(rng: random.Random, times: int) -> dict:
    word = re.compile(r"\w")
    texts = HANDPICKED + [pool_text(rng) for _ in range(1500 * times)]
    return {
        "unicode": unicodedata.unidata_version,
        "assigned": runs(lambda c: unicodedata.category(c) != "Cn"),
        "space": runs(str.isspace),
        "word": runs(word.match),
        "letter_mark_number": runs(lambda c: unicodedata.category(c)[0] in "LMN"),
        "decimal": runs(str.isdecimal),
        "printable": runs(str.isprintable),
        "casefold": {
            str(cp): s for cp in range(CODE_POINTS) if (s := chr(cp).casefold()) != chr(cp)
        },
        "texts": [
            {
                "in": t,
                "casefold": t.casefold(),
                "strip": t.strip(),
                "lstrip": t.lstrip(),
                "split": t.split(),
            }
            for t in texts
        ],
    }


# ─── Labels and promises ─────────────────────────────────────────────────────

# fmt: off
NAMES = [
    "Rooms", "ROOMS", "rooms!", "Room", "room service", "Suite", "suite deluxe", "Su\u00edte",
    "Garden", "Pricing", "plans", "FAQ", "El Chalt\u00e9n", "el", "the", "Deluxe", "with", "View",
    "Family", "d'Or", "\u0939\u093f\u0902\u0926\u0940", "\u30ab\u3099", "\u30ac", "\uff32oom",
    "Stra\u00dfe", "STRASSE", "...", "3", "\u2462",
]
THINGS = [
    "calendar", "room", "nights", "habitacion", "city", "suite room", "tarifas", "three nights",
    "...", "y",
]
FORMS = [
    "rooms", "cities", "habitaciones", "calendars", "opening", "ing", "xing", "checking", "open",
    "revisar", "mostrarte", "abrir", "ir", "buscando", "yendo", "abri\u00e9ndomela", "arlase",
    "si", "S\u00ed", "the", "a",
    "your", "las", "for", "now", "sorry", "just", "d\u00e9jame", "I\u2019m", "I'LL", "opened",
]
PIECES = [
    *(" ".join(lead) for lead in _LEADS),
    *sorted(_ES_VERBS),
    *sorted(_NOT),
    *sorted(_IF),
    *sorted(_SI_IF),
    *THINGS,
    *FORMS,
]
COMMON = [
    *(" ".join(lead) for lead in _LEADS),
    "abro", "te", "open", "opening", "abrir", "abriendo",
]
# fmt: on


def sentence(rng: random.Random) -> str:
    words = []
    for _ in range(rng.randint(0, 9)):
        kind = rng.random()
        word = rng.choice(COMMON if kind < 0.3 else THINGS if kind < 0.5 else PIECES)
        words.append(word.upper() if rng.random() < 0.1 else word)
    return "".join(w + rng.choice([" ", " ", " ", " ", ", ", " \u2026 "]) for w in words)


def claim(rng: random.Random, said: str) -> str:
    """Mostly words of the sentence itself, with a * in place of some, or this would nearly never match."""
    words = said.split()
    at = rng.randint(0, len(words))
    part = words[at : at + rng.randint(1, 7)]
    for _ in range(rng.randint(0, 3)):
        if part:
            i = rng.randrange(len(part))
            part[i : i + rng.randint(0, 5)] = ["*"]
    return " ".join([*part, rng.choice(["", "", "", "*", "now"])])


def label(rng: random.Random) -> str:
    return " ".join(rng.choice(NAMES) for _ in range(rng.randint(0, 4)))


def promises(rng: random.Random, times: int) -> dict:
    options = [[label(rng) for _ in range(rng.randint(0, 5))] for _ in range(3000 * times)]
    wants = [label(rng) if rng.random() < 0.7 or not o else rng.choice(o)[:9] for o in options]
    said = ["I'm going to no calendar", *(sentence(rng) for _ in range(5000 * times))]
    claims = [(claim(rng, s), s) for s in said]
    objects = [
        (["calendar"], said[0]),
        *(([rng.choice(THINGS) for _ in range(rng.randint(0, 4))], s) for s in said[1:]),
    ]
    texts = HANDPICKED + NAMES + [pool_text(rng) for _ in range(1500 * times)]
    return {
        "fold": [[t, fold(t), tokens(t)] for t in texts],
        "match": [[w, o, match_label(w, o)] for w, o in zip(wants, options, strict=True)],
        "claims": [[c, s, claim_in(c, s)] for c, s in claims],
        "promises": [[o, s, promise_in(tuple(o), s)] for o, s in objects],
    }


# ─── format_map ──────────────────────────────────────────────────────────────

FIELDS = [
    {"a": "Rooms", "b": "3", "by": "the visitor", "c": "\u00e9\U0001f642'\n", "w": ">9", "e": ""},
    {
        "a": 'it\'s "x" \\',
        "b": "\u0663",
        "by": "s",
        "c": "{a}",
        "w": "*^12.3",
        "e": "\ud83d",
        "a b": "z",
    },
]
# fmt: off
TEMPLATES = [
    "", "{", "}", "{{", "}}", "{{}}", "{{a}}", "{{{a}}}", "{a}}", "{a", "{}", "{0}", "{\u0663}",
    "{-1}", "{ a}", "{a b}", "{a}{by}", "{gone}", "{gone!r}", "{gone:5}|", "{gone[0]}", "{a!r}",
    "{a!s}", "{a!a}", "{c!a}", "{c!r}", "{a!x}", "{a!}", "{a!", "{a!r", "{a!r:", "{a!r:>9}",
    "{a!rs}", "{a!\u00e9}", "{a! r}", "{a!:}", "{a!}}", "{a:}", "{a::}", "{a:", "{a:9}|",
    "{a:<9}|", "{a:>9}|", "{a:^9}|", "{a:^10}|", "{a:=9}|", "{a:*>9}", "{a:\U0001f642^9}",
    "{a:<<9}", "{a:09}|", "{a:0>9}", "{a:<09}|", "{a:>09}|", "{a:00009}", "{a:9.2}|", "{a:.2}",
    "{a:.0}|", "{a:.}", "{a:.2s}", "{a:s}", "{a:d}", "{a:+}", "{a: }", "{a:-9}", "{a:#}", "{a:z}",
    "{a:,}", "{a:_}", "{a:,_}", "{a:_,}", "{a:,s}", "{a:9 }", "{a:\u0669}|", "{a:\u0661\u0662}|",
    "{a:99999999999999999999}", "{a:.99999999999999999999}", "{a:9.99999999999999999999}",
    "{a:>{b}}", "{a:{w}}", "{a:{w}}{b:{w}}", "{a:{gone}}", "{a:{b!r}}", "{a:{b:>{b}}}",
    "{a:{b:{b}}}", "{a:{b[0]}}", "{a:{}}", "{a:{0}}", "{a:{{}}}", "{a:}}", "{a:{b}", "{a:{b}}}",
    "{a[0]}", "{a[4]}", "{a[5]}", "{a[-1]}", "{a[x]}", "{a[]}", "{a[0}", "{a[0]x}", "{a[0][0]}",
    "{a[0][1]}", "{a[\u0660]}", "{a[00]}", "{a[99999999999999999999]}", "{c[1]}", "{[0]}",
    "{a[0]!r:>9}", "{a[{]}", "{a[}]}", "{a[:]}", "{a[!]}", "{a{b}}", "{{a}", "{a}{", "{a}}{",
    "{a.}", "{a.x}", "{a.upper}", "{a.__class__}", "{a.__class__.__name__}", "{a[0].x}",
    "{a[0].__doc__}", "{.a}", "{a..b}", "{a:{a.__class__}}", "{a\n}", "{!r}", "{:9}", "{a:>\n9}",
    "{99999999999999999999}", "{a!r!s}", "{a:!r}", "{a:{b}{b}}|", "{a:{b}.{b}}|", "{a:{c}}",
    "{e!r}", "{e:3}|", "{e}", "{b[0]:>3}", "{a[\U0001d7d8]}", "{a[\U0001d7cf]}", "{a:\U0001d7ff}|",
]
BITS = [
    *list("{{{}}}!!::..[[]]<>^=+-#0123zsrad,_ *\u00e9\u0662\U0001f642"),
    "a", "b", "c", "w", "by", "{a", "{b}", "{a:", "{w}",
]
# fmt: on


class Field(str):
    """A value that tells whether the template asked for an attribute of it."""

    asked: list[str] = []

    def __getattribute__(self, name: str) -> object:
        Field.asked.append(name)
        return super().__getattribute__(name)

    def __getitem__(self, index: object) -> str:
        return Field(super().__getitem__(index))


def field(rng: random.Random, depth: int = 0) -> str:
    out = rng.choice(["a", "b", "c", "by", "e", "w", "gone"])
    out += rng.choice(["", "", "", "", f"[{rng.choice('0012')}]"])
    out += rng.choice(["", "", "", "!r", "!s", "!a"])
    if rng.random() < 0.7:
        out += (
            ":"
            + rng.choice(["", "", "*", "0", "\U0001f642", "{"[depth:]])
            + rng.choice(["", "<", ">", "^", "^", "="])
        )
        out += (
            rng.choice(["", "", "0"])
            + rng.choice(["", "7", "12", "9", "\u0668"])
            + rng.choice(["", "", ".3", ".0", ".12"])
        )
        out += rng.choice(["", "", "s", "s", "d"]) if rng.random() < 0.5 else ""
        if depth < 2 and rng.random() < 0.2:
            out += "{" + field(rng, depth + 1) + "}"
    return out


def template(rng: random.Random) -> str:
    parts = [
        "{" + field(rng) + "}" if rng.random() < 0.6 else rng.choice(["x", "{{", "}}", " \u00e9"])
        for _ in range(rng.randint(1, 3))
    ]
    text = list("".join(parts))
    if rng.random() < 0.4:
        for _ in range(rng.randint(1, 3)):
            i = rng.randint(0, len(text))
            text[i : i + rng.randint(0, 1)] = rng.choice(BITS)
    return "".join(text)


REFUSED = (ValueError, LookupError, TypeError, AttributeError)


def formatted(text: str, fields: dict[str, str]) -> dict | None:
    row = {"template": text, "fields": FIELDS.index(fields)}
    Field.asked.clear()
    with contextlib.suppress(*REFUSED, MemoryError):
        text.format_map(_Blank({k: Field(v) for k, v in fields.items()}))
    # An attribute of a text is an object of Python's: Node refuses all of them.
    if any(name in text for name in Field.asked):
        return {**row, "error": True, "attribute": True}
    try:
        out = text.format_map(_Blank(fields))
    except REFUSED:
        return {**row, "error": True}
    except MemoryError:
        return None
    # A width of millions is right, and too long for a test.
    return {**row, "out": out} if len(out) < 1000 else None


def formats(rng: random.Random, times: int) -> list[dict]:
    texts = TEMPLATES + [template(rng) for _ in range(6000 * times)]
    texts += ["".join(rng.choices(BITS, k=rng.randint(1, 9))) for _ in range(3000 * times)]
    texts = [t for t in texts if not re.search(r"\d{4,19}(?!\d)", t) or t in TEMPLATES]
    rows = [formatted(t, fields) for t in texts for fields in FIELDS]
    return [row for row in rows if row]


# ─── Values ──────────────────────────────────────────────────────────────────

# fmt: off
NUMBERS = [
    "0", "-0", "1", "-7", "9007199254740991", "0.1", "-0.5", "1.5", "123456789.125", "0.0001",
    "0.00012", "0.00001", "1.5e-05", "-1.234e-7", "1e-7", "5e-324", "1e-100", "0.000099999",
    "1e21", "1e22", "1.5e300", "-1e100", "1.7976931348623157e308", "123456789012.5",
    "4503599627370495.5", "NaN", "Infinity", "-Infinity", "0.30000000000000004",
]
# fmt: on


def number(rng: random.Random) -> str:
    kind = rng.random()
    if kind < 0.3:
        return rng.choice(NUMBERS)
    if kind < 0.5:
        return str(rng.randint(-(2**53), 2**53) // 10 ** rng.randint(0, 15))
    x = (
        rng.uniform(-10, 10) * 10.0 ** rng.randint(-300, 300)
        if kind < 0.7
        else rng.uniform(-10, 10) * 10.0 ** rng.randint(-9, 9)
    )
    # A whole number below 1e21 is one text in JavaScript, and an int or a float in Python.
    return "0.5" if x.is_integer() and abs(x) < 1e21 else repr(x)


def value(rng: random.Random, depth: int = 0) -> str:
    kind = rng.random()
    if depth > 2 or kind < 0.6:
        return rng.choice(
            [
                lambda: number(rng),
                lambda: number(rng),
                lambda: json.dumps(pool_text(rng)),
                lambda: rng.choice(["true", "false", "null"]),
            ]
        )()
    items = [value(rng, depth + 1) for _ in range(rng.randint(0, 3))]
    if kind < 0.8:
        return f"[{', '.join(items)}]"
    # A key that is a whole number goes first in JavaScript.
    return (
        "{"
        + ", ".join(
            f"{json.dumps(f'k{i}' + pool_text(rng, 3))}: {item}" for i, item in enumerate(items)
        )
        + "}"
    )


def values(rng: random.Random, times: int) -> Iterable[dict]:
    for text in (
        NUMBERS
        + ["[]", "{}", '"it\'s"', "[null, true]"]
        + [value(rng) for _ in range(2500 * times)]
    ):
        read = json.loads(text)
        yield {"json": text, "str": str(read), "repr": repr(read), "ascii": ascii(read)}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--seed", type=int, default=20261231)
    parser.add_argument("--times", type=int, default=1)
    options = parser.parse_args()
    # Python would really write a text a billion characters wide. A row that needs so much is left out.
    resource.setrlimit(resource.RLIMIT_AS, (2**31, 2**31))
    seed, times = options.seed, options.times
    files = {
        "callguard.json": callguard(random.Random(seed), times),
        "pyunicode.json": pyunicode(random.Random(seed + 1), times),
        "text_rules.json": {
            **promises(random.Random(seed + 2), times),
            "field_sets": FIELDS,
            "formats": formats(random.Random(seed + 3), times),
            "values": list(values(random.Random(seed + 4), times)),
        },
    }
    for name, data in files.items():
        (GENERATED / name).write_text(json.dumps(data, separators=(",", ":")) + "\n")
        print(f"wrote {name}: {', '.join(f'{len(v)} {k}' for k, v in data.items())}")


if __name__ == "__main__":
    main()
