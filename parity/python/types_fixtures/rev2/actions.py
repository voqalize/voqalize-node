"""Enums of both kinds, and time.

No 1.0 among the numbers: Python writes it so, and JavaScript cannot tell it from 1."""

from __future__ import annotations

from datetime import datetime
from enum import Enum, IntEnum

from voqalize.sdk import Action, AppEvent


class Color(str, Enum):
    """Colour to paint."""

    RED = "red"
    BACK = "back\\slash"
    QUOTE = "it's"
    UNI = "café"


class Priority(IntEnum):
    NEG = -1
    LOW = 0
    HIGH = 5


class Ratio(float, Enum):
    HALF = 0.5
    QUARTER = 0.25


class Mode(str, Enum):
    """Only an event reaches this."""

    A = "a"
    B = "b"


class SetTheme(Action):
    color: Color
    colors: list[Color]
    maybe: Color | None
    prio: Priority
    by_prio: dict[str, Priority]
    ratio: Ratio
    when: datetime
    plain: str


class ModeChanged(AppEvent):
    mode: Mode
    modes: list[Mode]
    prio: Priority | None = None
    when: datetime | None = None
