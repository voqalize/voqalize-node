"""Tests of checksums.py: every way the generated data can differ is noticed.

python3 python/test_checksums.py
"""

from __future__ import annotations

import contextlib
import io
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import checksums

FILES = ("a.json", "b/c.json")


class Checksums(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.write("PIN", "sdk==1\n")
        for name in FILES:
            self.write(f"generated/{name}", name)
        self.run_it("--record")

    def write(self, name: str, text: str) -> None:
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def run_it(self, *argv: str) -> tuple[int, str]:
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            code = checksums.main(list(argv), self.root, FILES)
        return code, out.getvalue()

    def test_what_was_recorded_passes(self) -> None:
        assert self.run_it()[0] == 0

    def test_a_changed_file_fails_and_is_named(self) -> None:
        self.write("generated/b/c.json", "other")
        code, out = self.run_it()
        assert code == 1
        assert "b/c.json" in out
        assert "a.json" not in out

    def test_a_missing_and_an_extra_file_fail(self) -> None:
        self.write("generated/d.json", "")
        assert "d.json" in self.run_it()[1]
        (self.root / "generated/d.json").unlink()
        (self.root / "generated/a.json").unlink()
        code, out = self.run_it()
        assert (code, "not in generated/: a.json" in out) == (1, True)

    def test_a_missing_checksum_fails(self) -> None:
        recorded = self.root / "generated.sha256"
        recorded.write_text("\n".join(recorded.read_text().splitlines()[:-1]) + "\n")
        assert self.run_it()[0] == 1
        recorded.unlink()
        assert self.run_it()[0] == 1

    def test_the_checksums_are_of_one_python(self) -> None:
        self.write("PIN", "sdk==2\n")
        assert self.run_it()[0] == 1
        self.write("generated/a.json", "new")
        assert self.run_it("--record")[0] == 0
        assert self.run_it()[0] == 0

    def test_a_change_is_recorded_only_by_name(self) -> None:
        self.write("generated/a.json", "new")
        assert self.run_it("--record")[0] == 1
        assert self.run_it("--record", "b/c.json")[0] == 1
        assert self.run_it("--record", "nothing.json")[0] == 1
        assert self.run_it()[0] == 1
        assert self.run_it("--record", "a.json")[0] == 0
        assert self.run_it()[0] == 0


if __name__ == "__main__":
    unittest.main()
