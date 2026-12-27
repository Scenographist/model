import os
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.runtime import footprint
from scenographist_ml.runtime.footprint import disk_bytes, start


def test_a_file_with_two_names_counts_once(tmp_path: Path) -> None:
    (tmp_path / "a").write_bytes(b"x" * 100_000)
    one = disk_bytes(tmp_path)
    os.link(tmp_path / "a", tmp_path / "b")
    assert one >= 100_000 and disk_bytes(tmp_path) == one


def test_memory_that_is_used_is_seen_and_a_missing_library_is_no_number() -> None:
    small, large = start("pass"), start("x = b'1' * 80_000_000")
    assert small and large and small[1] and large[1] and large[1] - small[1] > 70_000_000
    assert start("import a_library_that_nobody_installed") is None
    with pytest.raises(Exception, match="non-zero exit"):
        start("raise ValueError")


def test_every_part_is_there(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(footprint, "PARTS", {"python": "pass", "none": "import a_library_that_nobody_installed"})
    parts: Any = footprint.footprint(1)["parts"]
    assert parts["none"] == "not installed" and parts["python"]["medianMs"] > 0
