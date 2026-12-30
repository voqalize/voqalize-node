"""Write types/<name>.ts: what the pinned Python SDK's `voqalize types` prints for each module in types_fixtures/.

test/cli-types.test.ts gives Node's command the same shapes, written in
test/fixtures/types/<name>.ts, and wants the same text.

    .venv/bin/python python/types_gen.py
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE.parent / "generated" / "types"


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for module in sorted((HERE / "types_fixtures").glob("*/actions.py")):
        name = module.parent.name
        # A process for each: every one of them is a module called actions.
        command = [sys.executable, "-m", "voqalize.sdk.cli", "types", f"{name}/actions.py"]
        text = subprocess.run(
            command, cwd=HERE / "types_fixtures", check=True, capture_output=True, text=True
        ).stdout
        (OUT / f"{name}.ts").write_text(text, encoding="utf-8")


if __name__ == "__main__":
    main()
