"""Write results/schemas.json: layer 6, what each model API is told about a tool's arguments.

    .venv/bin/python -I python/field_tags.py

One case for each model below, which together hold everything pydantic's Field
can say of an argument. Each is the argument of one tool, "show". What
google-genai declares to Gemini and what voqalize.sdk._portable declares to
OpenAI is written down with every reference written in place (CONTRACT.md,
"Layer 6"). The models are those of the Go SDK (voice/testdata/field_tags),
without their reading of arguments: another language checks those with its own
schema library.
"""

from __future__ import annotations

import json
import sys
import warnings
from enum import Enum, IntEnum
from pathlib import Path
from typing import Any, Literal

ROOT = Path(__file__).resolve().parents[1]  # parity/
sys.path.insert(0, str(ROOT / "python"))

from google.genai import types
from pydantic import BaseModel, Field, computed_field

from cases_runner import source
from voqalize.sdk import AppEvent
from voqalize.sdk._portable import declare
from voqalize.sdk.actions import Action

OUT = ROOT / "generated" / "results" / "schemas.json"

Tone = Literal["soft", "firm"]
Level = Literal[1, 2]
Only = Literal["one"]
ToneEnum = Enum("Tone", {"SOFT": "soft", "FIRM": "firm"}, type=str)
LevelEnum = IntEnum("Level", {"LOW": 1, "HIGH": 2})
RatioEnum = Enum("Ratio", {"HALF": 0.5, "TWO": 2.0}, type=float)


class DefStr(BaseModel):
    v: str = "other"


class DefStrQuoted(BaseModel):
    v: str = 'say "hi", \u0939\u093f 5'


class DefInt(BaseModel):
    v: int = 3


class DefFloat(BaseModel):
    v: float = 0.5


class DefFloatInt(BaseModel):
    v: float = 1


class DefFloatWhole(BaseModel):
    v: float = 1.0


class DefBool(BaseModel):
    v: bool = True


class DefNone(BaseModel):
    v: str | None = None


class DefOptStr(BaseModel):
    v: str | None = "x"


class DefOptInt(BaseModel):
    v: int | None = 7


class DefList(BaseModel):
    v: list[str] = []


class DefListFull(BaseModel):
    v: list[int] = [1, 2]


class DefListNone(BaseModel):
    v: list[str] | None = None


class DefDict(BaseModel):
    v: dict[str, int] = {"a": 1}


class FacList(BaseModel):
    v: list[str] = Field(default_factory=list)


class FacListFull(BaseModel):
    v: list[str] = Field(default_factory=lambda: ["a"])


class FacDict(BaseModel):
    v: dict[str, int] = Field(default_factory=dict)


class FacStr(BaseModel):
    v: str = Field(default_factory=lambda: "made")


class ReqLit(BaseModel):
    v: Tone


class ReqOptLit(BaseModel):
    v: Tone | None


class DefLit(BaseModel):
    v: Tone = "firm"


class DefLitNone(BaseModel):
    v: Tone | None = None


class DefLitOpt(BaseModel):
    v: Tone | None = "soft"


class DefLitInt(BaseModel):
    v: Level = 2


class OneLit(BaseModel):
    v: Only


class ListLit(BaseModel):
    v: list[Tone] = Field(description="Each tone.")


class ListLitNone(BaseModel):
    v: list[Tone] | None = None


class DictLit(BaseModel):
    v: dict[str, Tone]


class DescLit(BaseModel):
    v: Tone | None = Field(default=None, description="Which tone.")


class IntGeLe(BaseModel):
    v: int = Field(1, ge=1, le=20)


class IntGtLt(BaseModel):
    v: int = Field(gt=1, lt=3)


class IntOptGe(BaseModel):
    v: int | None = Field(default=None, ge=1, le=5)


class IntReqOpt(BaseModel):
    v: int | None = Field(ge=1)


class IntBadDef(BaseModel):
    v: int = Field(0, ge=1)


class FloatGeLe(BaseModel):
    v: float = Field(ge=0.5, le=2)


class FloatGtLt(BaseModel):
    v: float = Field(gt=0, lt=2.5)


class StrLen(BaseModel):
    v: str = Field(min_length=1, max_length=3)


class StrOptLen(BaseModel):
    v: str | None = Field(default=None, max_length=3)


class ListLen(BaseModel):
    v: list[int] = Field(min_length=1, max_length=2)


class ListOptLen(BaseModel):
    v: list[int] | None = Field(default=None, min_length=1)


class FacListLen(BaseModel):
    v: list[int] = Field(default_factory=list, max_length=2)


class DictLen(BaseModel):
    v: dict[str, int] = Field(min_length=1, max_length=1)


class UintLen(BaseModel):
    v: int = Field(3, ge=2, lt=20)


class MsLen(BaseModel):
    v: int = Field(5, ge=2, lt=20)


class KeyLit(BaseModel):
    v: dict[Tone, int]


class KeyLitOne(BaseModel):
    v: dict[Only, Any]


class KeyLitInt(BaseModel):
    v: dict[Level, int]


class DefDeep(BaseModel):
    v: dict[str, dict[str, int]] = {"z": {"y": 1, "b": 2}, "a": {}}


class DefObjects(BaseModel):
    v: list[dict[str, dict[str, int]]] = [{"z": {"y": 1, "b": 2}, "a": {}}]


class Leaf(BaseModel):
    """A leaf."""

    x: int = Field(1, ge=1, description="How many.")
    tone: Tone = "soft"
    tags: list[str] = Field(default_factory=list)


class Nested(BaseModel):
    v: Leaf


class NestedNone(BaseModel):
    v: Leaf | None = Field(default=None, description="Maybe a leaf.")


class NestedFac(BaseModel):
    v: Leaf = Field(default_factory=Leaf)


class NestedList(BaseModel):
    v: list[Leaf] = Field(min_length=1)


class Computed(BaseModel):
    v: int = 2

    @computed_field
    @property
    def total(self) -> int:
        """Twice."""
        return self.v * 2


class ComputedAct(Action):
    v: int = 2

    @computed_field
    @property
    def total(self) -> int:
        """Twice."""
        return self.v * 2


class Empty(BaseModel):
    pass


class EmptyDoc(BaseModel):
    """Nothing to say."""


class EmptyAct(Action):
    """End it."""


class Described(BaseModel):
    v: str | None = Field(None, description=f"One of: {', '.join(['a', 'b'])}.")


class Act(Action):
    v: Tone = "firm"
    n: int = Field(1, ge=1)
    note: str | None = None


class LeafEvent(AppEvent):
    v: int = Field(3, ge=1, le=9)
    leaf: Leaf = Field(default_factory=Leaf)
    leaves: list[Leaf] = Field(default_factory=list)


class PlainEvent(AppEvent):
    v: int = Field(3, ge=1, le=9)
    note: str | None = Field(default=None, max_length=2)
    path: list[str] = Field(default_factory=list, max_length=2)


class TabEvent(AppEvent):
    v: ToneEnum
    other: ToneEnum | None = None
    level: LevelEnum = 1
    tones: list[ToneEnum] = Field(default_factory=list)


class LevelEvent(AppEvent):
    v: LevelEnum


class LevelsEvent(AppEvent):
    v: list[LevelEnum] | None = None


class RatioEvent(AppEvent):
    v: RatioEnum


class KeyEvent(AppEvent):
    v: dict[LevelEnum, int]


class KeyToneEvent(AppEvent):
    v: dict[ToneEnum, int]


MODELS = [
    DefStr,
    DefStrQuoted,
    DefInt,
    DefFloat,
    DefFloatInt,
    DefFloatWhole,
    DefBool,
    DefNone,
    DefOptStr,
    DefOptInt,
    DefList,
    DefListFull,
    DefListNone,
    DefDict,
    FacList,
    FacListFull,
    FacDict,
    FacStr,
    ReqLit,
    ReqOptLit,
    DefLit,
    DefLitNone,
    DefLitOpt,
    DefLitInt,
    OneLit,
    ListLit,
    ListLitNone,
    DictLit,
    DescLit,
    IntGeLe,
    IntGtLt,
    IntOptGe,
    IntReqOpt,
    IntBadDef,
    FloatGeLe,
    FloatGtLt,
    StrLen,
    StrOptLen,
    ListLen,
    ListOptLen,
    FacListLen,
    DictLen,
    UintLen,
    MsLen,
    KeyLit,
    KeyLitOne,
    KeyLitInt,
    DefDeep,
    DefObjects,
    Nested,
    NestedNone,
    NestedFac,
    NestedList,
    Computed,
    ComputedAct,
    Empty,
    EmptyDoc,
    EmptyAct,
    Described,
    Act,
    LeafEvent,
    PlainEvent,
    TabEvent,
    LevelEvent,
    LevelsEvent,
    RatioEvent,
    KeyEvent,
    KeyToneEvent,
]


def tool(model: type[BaseModel]) -> Any:
    async def show(args: model) -> str:  # type: ignore[valid-type]
        """Show."""
        return "shown"

    show.__annotations__["args"] = model
    show.__annotations__["return"] = str
    return show


def in_place(node: Any, defs: dict[str, Any]) -> Any:
    """A schema without references: each is the schema it names, and what stands beside it wins."""
    if isinstance(node, list):
        return [in_place(n, defs) for n in node]
    if not isinstance(node, dict):
        return node
    rest = {k: in_place(v, defs) for k, v in node.items() if k not in ("$ref", "$defs")}
    if "$ref" not in node:
        return rest
    name = node["$ref"].removeprefix("#/$defs/")
    return {**in_place(defs[name], defs), **rest}


def flat(schema: dict[str, Any]) -> dict[str, Any]:
    out = in_place(schema, schema.get("$defs", {}))
    if "$ref" in json.dumps(out):
        raise SystemExit(f"a reference is left: {out}")
    return out


def case(model: type[BaseModel]) -> dict[str, Any]:
    fn = tool(model)
    gemini = types.FunctionDeclaration.from_callable_with_api_option(
        callable=fn, use_json_schema=True
    ).model_dump(mode="json", by_alias=True, exclude_none=True)
    for key in ("parametersJsonSchema", "responseJsonSchema"):
        gemini[key] = flat(gemini[key])
    openai = declare(fn)
    return {
        "name": model.__name__,
        "gemini": gemini,
        "openai": {
            "name": openai.name,
            "description": openai.description,
            "parameters": flat(openai.parameters),
        },
    }


def main() -> int:
    warnings.simplefilter("ignore")
    cases = [case(m) for m in MODELS]
    if len({c["name"] for c in cases}) != len(cases):
        raise SystemExit("two models have one name")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    doc = {"source": source(), "cases": sorted(cases, key=lambda c: c["name"])}
    OUT.write_text(json.dumps(doc, indent=2, ensure_ascii=False, sort_keys=True) + "\n")
    print(f"wrote {OUT.relative_to(ROOT)}: {len(cases)} cases")
    return 0


if __name__ == "__main__":
    sys.exit(main())
