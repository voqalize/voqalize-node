"""Write what Python's `voqalize stage` commands print and write, for the tests of the Node ones.

    .venv/bin/python -I python/stage_gen.py

One file, stage_gen.json: a list of runs, each with its arguments, its exit code, what it printed and the
files it wrote. Every spec in stage/specs/ is generated, checked and checked with --strict; the rest are
commands over all of them, a small budget, the schema, and what goes wrong. The specs are named from the
root of the repository, and the folder that the files go to is OUT.
"""

import contextlib
import io
import json
import os
import sys
import tempfile
from pathlib import Path
from typing import Any

for _var in [v for v in os.environ if v.startswith("VOQAL")]:
    del os.environ[_var]

from voqalize.sdk.cli import main as voqalize

PARITY = Path(__file__).resolve().parents[1]


def run(argv: list[str]) -> dict[str, Any]:
    """One command, in a folder of its own. A message of SystemExit goes to stderr with exit code 1, as
    Python itself prints it."""
    out, err = io.StringIO(), io.StringIO()
    with tempfile.TemporaryDirectory() as folder:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                code = voqalize([a.replace("OUT", folder) for a in argv])
            except SystemExit as e:
                if isinstance(e.code, str):
                    print(e.code, file=sys.stderr)
                code = 1 if isinstance(e.code, str) else int(e.code or 0)
        files = {p.name: p.read_text(encoding="utf-8") for p in sorted(Path(folder).iterdir())}

        def told(text: str) -> str:
            return text.replace(folder, "OUT")

        return {
            "argv": argv,
            "exit": code,
            "stdout": told(out.getvalue()),
            "stderr": told(err.getvalue()),
            "files": {name: told(text) for name, text in files.items()},
        }


def main() -> None:
    os.chdir(PARITY.parent)
    specs = [
        p.relative_to(PARITY.parent).as_posix() for p in sorted(PARITY.glob("stage/specs/*.json"))
    ]
    runs = []
    for spec in specs:
        runs += [
            run(
                [
                    "stage",
                    "gen",
                    spec,
                    "--ts",
                    "OUT/s.ts",
                    "--json",
                    "OUT/s.json",
                    "--prompt",
                    "OUT/s.txt",
                ]
            ),
            run(["stage", "check", spec]),
            run(["stage", "check", "--strict", spec]),
        ]
    shop = "parity/stage/specs/shop.json"
    runs += [
        run(["stage", "check", *specs]),
        run(["stage", "check", "--budget", "20", shop]),
        run(["stage", "gen", shop, "--prompt", "OUT/only.txt"]),
        run(["stage", "schema"]),
        run(["stage", "schema", "-o", "OUT/schema.json"]),
        run(["stage", "gen", "OUT/none.json", "--ts", "OUT/s.ts"]),
        run(["stage", "check", shop, "OUT/none.json"]),
        run(["types", "--scene", shop]),
    ]
    text = json.dumps(runs, ensure_ascii=False, indent=1) + "\n"
    (PARITY / "generated").mkdir(exist_ok=True)
    (PARITY / "generated" / "stage_gen.json").write_text(text, encoding="utf-8")
    print(f"{len(specs)} specs, {len(runs)} commands")


if __name__ == "__main__":
    main()
