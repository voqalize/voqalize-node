"""Hold the generated files to the checksums in generated.sha256.

The files themselves are never committed. A checksum that is not the committed
one means that Python, a generator, a case or a library in requirements.txt
gives other data than before, and this fails until somebody has looked.

    python3 python/checksums.py                     # check; exit 1 on any difference
    python3 python/checksums.py --record            # after a new PIN, or for a new file
    python3 python/checksums.py --record golden/frames.json
                                                    # this file was changed on purpose

While PIN stays the same, --record refuses to change the checksum of a file
that is not named. Standard library only.
"""

from __future__ import annotations

import argparse
import hashlib
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]  # parity/
# What the generators and runners write. Nothing else belongs in generated/.
FILES = (
    "app_events/parse.json",
    "brainjwt.json",
    "callguard.json",
    "conformance/reference.json",
    "conformance/texts.json",
    "cues.json",
    "gemini_requests.json",
    "golden/frames.json",
    "http/bodies.json",
    "openai_requests.json",
    "pyjson.json",
    "pyunicode.json",
    "results/contract.json",
    "results/frames.json",
    "results/schemas.json",
    "results/stage.json",
    "stage_gen.json",
    "stage_random.json",
    "stage_specs.json",
    "surface/python.json",
    "text_rules.json",
    "tool_args.json",
    "tool_output.json",
    "types/rev1.ts",
    "types/rev2.ts",
    "types/rev3.ts",
    "types/screen.ts",
    "types/tags.ts",
)


def read(recorded: Path) -> tuple[str, dict[str, str]]:
    """The Python version the checksums are of, and the checksums."""
    if not recorded.exists():
        return "", {}
    first, *lines = recorded.read_text().splitlines()
    return first.removeprefix("# "), {name: sha for sha, name in (x.split("  ") for x in lines)}


def main(argv: list[str], root: Path = ROOT, files: tuple[str, ...] = FILES) -> int:
    ap = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    ap.add_argument("--record", nargs="*", metavar="FILE", help="write generated.sha256")
    args = ap.parse_args(argv)
    folder, recorded = root / "generated", root / "generated.sha256"
    pin = (root / "PIN").read_text().strip()
    old_pin, old = read(recorded)

    def fail(text: str) -> int:
        print(f"checksums: {text}", file=sys.stderr)
        return 1

    have = {p.relative_to(folder).as_posix() for p in folder.rglob("*") if p.is_file()}
    if missing := sorted(set(files) - have):
        return fail(f"not in generated/: {', '.join(missing)} (make generate writes them)")
    if extra := sorted(have - set(files)):
        return fail(f"in generated/, though nothing writes them: {', '.join(extra)}")
    new = {name: hashlib.sha256((folder / name).read_bytes()).hexdigest() for name in sorted(files)}
    changed = [name for name in new if name in old and old[name] != new[name]]

    if args.record is None:
        if old_pin != pin:
            return fail(f"generated.sha256 is of {old_pin or 'nothing'}, and PIN is {pin}")
        if new != old:
            names = changed + sorted(new.keys() ^ old.keys())
            return fail(f"not what was recorded, though PIN is still {pin}: {', '.join(names)}")
        print(f"{len(new)} generated files are the recorded ones, of {pin}")
        return 0

    if unknown := sorted(set(args.record) - set(files)):
        return fail(f"no such generated file: {', '.join(unknown)}")
    if old_pin == pin and (unnamed := [n for n in changed if n not in args.record]):
        return fail(f"changed, though PIN did not: {', '.join(unnamed)}. If you meant it, name it")
    recorded.write_text("".join([f"# {pin}\n", *(f"{sha}  {name}\n" for name, sha in new.items())]))
    print(f"recorded {len(new)} checksums, {len(changed)} changed")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
