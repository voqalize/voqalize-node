"""What Python's conformance kit prints, for Node's kit to print the same.

    python python/conformance_texts.py        # writes generated/conformance/texts.json

The catalog with its descriptions, the report of every kind of run, the messages of the checks that
hold no value (Node writes values as JSON, not as Python's repr), the URL that the kit dials, and how a
closed connection reads. test/conformance/ compares.
"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from websockets.exceptions import ConnectionClosedError, ConnectionClosedOK, InvalidURI
from websockets.frames import Close
from websockets.uri import parse_uri

from voqalize.conformance import CATALOG, Report, ScenarioResult, SpeechObs, Turn, checks
from voqalize.conformance.report import _AUTH_OFF, _GRAMMAR_OFF, _NO_GRAMMAR
from voqalize.conformance.wire_voqalize import with_session_id
from voqalize.sdk.wire import InterruptionFrame

OUT = Path(__file__).resolve().parents[1] / "generated" / "conformance" / "texts.json"

PASS = {"passed": True, "duration_s": 0.0123}
FAIL = {"passed": False, "duration_s": 1.5, "error": "ConformanceError: brain did not greet"}
LINES = {"passed": False, "duration_s": 0.2, "error": "ConformanceError: one\n  got: two"}
SILENT = {"passed": False, "duration_s": 0.0004}
LONG = "brain_error_after_speech_keeps_heard"


def skip(reason: str | None) -> dict[str, Any]:
    return {"passed": False, "duration_s": 0.0, "skipped": True, "skip_reason": reason}


REPORTS: list[list[tuple[str, dict[str, Any]]]] = [
    [],
    [("greeting", PASS), (LONG, PASS)],
    [("greeting", FAIL), ("single_turn", LINES), ("multi_turn", SILENT), (LONG, PASS)],
    [("greeting", PASS), ("barge_in", skip(_NO_GRAMMAR)), ("reject_bad_token", skip(_AUTH_OFF))],
    [
        ("greeting", FAIL),
        ("two_units_one_turn", skip(_GRAMMAR_OFF)),
        ("reject_bad_token", skip(_AUTH_OFF)),
        ("barge_in", skip(_GRAMMAR_OFF)),
        (LONG, skip(None)),
    ],
]


def report(rows: list[tuple[str, dict[str, Any]]]) -> dict[str, Any]:
    results = [ScenarioResult(name=name, description="d", **fields) for name, fields in rows]
    return {
        "results": [{"name": name, **fields} for name, fields in rows],
        "summary": Report(results).summary(),
    }


NUMBERS = [
    *(
        "5",
        "5.",
        ".5",
        "+5",
        "-5",
        "1e1",
        "1E+1",
        "05",
        "1_000",
        "1e1_0",
        "1__0",
        "_1",
        "1_",
        "1_.5",
        "1._5",
    ),
    *(
        " 5 ",
        "\t5\n",
        "",
        "  ",
        "0x5",
        "0b1",
        "0o7",
        "inf",
        "-inf",
        "+Infinity",
        "INF",
        "nan",
        "-nan",
    ),
    *(
        "infinit",
        "1e999",
        "5f",
        "1,5",
        "٥",
        "\u00a05",
        "\ufeff5",
        "\x1c5",
        "1e",
        "e1",
        ".",
        "5 5",
        "--5",
    ),
]


def read(kind: type, text: str) -> str | None:
    """The number, as text: JSON has no infinity. None when Python refuses it."""
    try:
        return repr(kind(text))
    except ValueError:
        return None


def invalid(url: str) -> str:
    try:
        parse_uri(url)
    except InvalidURI as error:
        return str(error)
    raise AssertionError(f"{url} is a good URL")


def turn(*units: tuple[int, bool, list[str]], turn_id: int = 2) -> Turn:
    seen = [SpeechObs(i, 0.0, ended=ended, texts=texts) for i, ended, texts in units]
    return Turn(turn_id, seen, completed=bool(seen) and all(unit.ended for unit in seen))


def message(check: Any, *args: Any) -> str:
    try:
        check(*args)
    except checks.ConformanceError as error:
        return str(error)
    raise AssertionError(f"{check.__name__} found nothing wrong")


def main() -> None:
    echo = SimpleNamespace(log=[SimpleNamespace(frame=InterruptionFrame(through_turn=2))])
    silent = SimpleNamespace(turns={}, log=[])
    closes = [
        (rcvd, sent, first)
        for rcvd, sent, first in [
            *(
                (Close(code, reason), Close(code, reason), True)
                for code, reason in [
                    *((code, "") for code in (1000, 1001, 1002, 1003, 1005, 1007, 1008, 1009)),
                    *(
                        (code, "")
                        for code in (1010, 1011, 1012, 1013, 1014, 1016, 2999, 3000, 3999)
                    ),
                    *((4000, "unauthorized"), (4999, ""), (1011, "boom")),
                ]
            ),
            (Close(1000, ""), Close(1000, ""), False),
            (Close(4000, "x"), Close(1000, ""), False),
            (None, Close(1000, ""), None),
            (None, None, None),
        ]
    ]
    ok = (1000, 1001)
    data = {
        "catalog": [
            {
                "name": s.name,
                "description": s.description,
                "requiresReference": s.requires_reference,
                "tags": list(s.tags),
            }
            for s in CATALOG
        ],
        "reports": [report(rows) for rows in REPORTS],
        "skips": {"noGrammar": _NO_GRAMMAR, "grammarOff": _GRAMMAR_OFF, "authOff": _AUTH_OFF},
        "checks": {
            "open": message(checks.check_brackets_closed, turn((3, True, []), (4, False, []))),
            "incomplete": message(checks.check_completed, turn()),
            "wordless": message(checks.check_spoke, turn((3, True, []))),
            "first": message(checks.check_speech_ids_monotonic, turn((0, True, []))),
            "unbound": message(checks.check_bound_to_turn, silent, turn()),
            "noGreeting": message(checks.check_greeting, silent, None),
            "greetingTurn": message(
                checks.check_greeting, silent, turn((1, True, ["hi"]), turn_id=7)
            ),
            "echo": message(checks.check_watermark_not_echoed, echo),
        },
        "urls": [
            {"url": url, "dialled": with_session_id(url, "conf-1 é~*")}
            for url in [
                "ws://127.0.0.1:8787",
                "ws://h:1/",
                "wss://h/brain?a=1&session_id=old&b=&b=x%20y+z&flag",
                "ws://h/p?&&a=%C3%A9~*",
                "ws://h/p?#frag",
            ]
        ],
        "numbers": [
            {"text": text, "float": read(float, text), "int": read(int, text)} for text in NUMBERS
        ],
        "badUrls": [
            {"url": url, "error": invalid(with_session_id(url, "s"))}
            for url in [
                *("http://h:1", "https://h/brain", "h:1", "nonsense", "ws://", "ws://:1/a"),
                *("ws://h/a#b", "ws://me@h/a", "HTTP://h", ""),
            ]
        ],
        "closes": [
            {
                "code": None if rcvd is None else rcvd.code,
                "reason": "" if rcvd is None else rcvd.reason,
                "closedHere": sent is not None and not first,
                "name": (
                    ConnectionClosedOK
                    if rcvd is not None and rcvd.code in ok
                    else ConnectionClosedError
                ).__name__,
                "text": str(ConnectionClosedError(rcvd, sent, first)),
            }
            for rcvd, sent, first in closes
        ],
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(data, indent=1, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
