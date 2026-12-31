"""Write tool_args.json: which arguments Python's tools take, for test/unit/tool-args.test.ts.

    .venv/bin/python -I python/tool_args.py

Each case is one model (the test has the same in zod) and the JSON text that a
model sent: whether the tool ran, and the arguments it was handed. Python's
tools read "2" as the number 2; Node follows the schema. So `strict` also says
whether pydantic takes the text without reading it that way. From the Go SDK's
voice/testdata/tool_args, without the NaN and Infinity that are no JSON.
"""

from __future__ import annotations

import asyncio
import json
import sys
import warnings
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ValidationError

from voqalize.sdk._portable import declare
from voqalize.sdk.actions import Action

ROOT = Path(__file__).resolve().parents[1]  # parity/
OUT = ROOT / "generated" / "tool_args.json"


class Inner(BaseModel):  # an unknown field is dropped
    x: int


class InnerA(Action):  # an unknown field is refused
    x: int


class TStr(BaseModel):
    v: str


class TInt(BaseModel):
    v: int


class TFloat(BaseModel):
    v: float


class TBool(BaseModel):
    v: bool


class TOpt(BaseModel):
    v: int | None


class TDef(BaseModel):
    v: int = 0


class TDefNone(BaseModel):
    v: str | None = None


class TList(BaseModel):
    v: list[int]


class TDict(BaseModel):
    v: dict[str, int]


class TNested(BaseModel):
    v: Inner


class TNestedA(BaseModel):
    v: InnerA


class TLit(BaseModel):
    v: Literal["soft", "firm"]


class TLitInt(BaseModel):
    v: Literal[1, 2]


class TTwo(BaseModel):
    item_id: str
    quantity: int


class TAct(Action):
    v: int


MODELS = [
    TStr,
    TInt,
    TFloat,
    TBool,
    TOpt,
    TDef,
    TDefNone,
    TList,
    TDict,
    TNested,
    TNestedA,
    TLit,
    TLitInt,
    TTwo,
    TAct,
]

# fmt: off
VALUES = [
    "1", "0", "-3", "1.0", "1.5", "2.0", "1e3", "1e20", "-0.0", "9007199254740991",
    "9223372036854775807", '"1"', '"2"', '" 2 "', '"1.0"', '"1.5"', '"1_000"', '"1e3"', '"abc"', '""',
    '"inf"', '"nan"', "true", "false", '"true"', '"yes"', '"off"', '"0"', "null",
    "[]", "[1, 2, 3]", '[1, "2", 3.0]', '[1, "x"]', "[1, null]", "[[1]]",
    "{}", '{"x": 1}', '{"x": 1, "y": 2}', '{"x": "1", "y": 2}', '{"x": null}', '{"a": "3", "b": true}',
    '"soft"', '"Soft"', '"firm"',
]
TEXTS = [
    "{}", '{"V": 1}', '{"v": 1, "extra": 1}', '{"item_id": "sku-1", "quantity": 3}',
    '{"item_id": "sku-1", "quantity": "3"}', '{"item_id": 7, "quantity": 3}',
    '{"item_id": "a", "quantity": 2.5}', '{"item_id": "a", "quantity": 2, "note": "x"}',
    '{"item_id": "a"}', '{"v": "2", "v": 1}',
]
# fmt: on


class Ran(Exception):
    def __init__(self, args: BaseModel) -> None:
        self.args_read = args


async def run(model: type[BaseModel], text: str) -> dict[str, Any]:
    async def fn(args: BaseModel) -> str:
        """Echo."""
        raise Ran(args)

    fn.__annotations__["args"] = model
    case = {"model": model.__name__, "args": text}
    try:
        await declare(fn).call(json.loads(text))
    except Ran as ran:
        # As text: "inf" gives an infinity, which no JSON holds.
        read = json.dumps(ran.args_read.model_dump())
    except Exception:
        return {**case, "ran": False, "strict": False}
    else:
        raise SystemExit("the tool neither ran nor refused")
    try:
        model.model_validate(json.loads(text), strict=True)
        strict = True
    except ValidationError:
        strict = False
    return {**case, "ran": True, "strict": strict, "read": read}


async def main() -> int:
    warnings.simplefilter("ignore")
    texts = [f'{{"v": {v}}}' for v in VALUES] + TEXTS
    cases = [await run(model, text) for model in MODELS for text in texts]
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(cases, indent=1, ensure_ascii=False) + "\n")
    print(f"wrote {OUT.relative_to(ROOT)}: {len(cases)} cases")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
