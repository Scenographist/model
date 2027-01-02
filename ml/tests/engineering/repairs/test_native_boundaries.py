"""Public regression and seeded-defect controls through real Rust and SQLite boundaries."""

from __future__ import annotations

import hashlib
import json
import shutil
import sqlite3
import subprocess
from contextlib import closing
from pathlib import Path
from typing import Final

import pytest

ROOT: Final = Path(__file__).resolve().parents[4]
MANIFEST: Final = ROOT / "contracts/evaluation/engineering-repairs/cross-language.v1.json"
FROZEN: Final = "9784c23a4a56ab094bc192f041093ff100d098c5db3f65ad57fccd952450d423"
SOURCE: Final = Path(__file__).with_name("fixtures") / "native_boundary.rs"
RAW = MANIFEST.read_bytes()
CASES = json.loads(RAW)


def test_manifest_keeps_the_preregistered_vectors() -> None:
    assert hashlib.sha256(RAW).hexdigest() == FROZEN
    assert CASES["schema"] == "sceno.model.engineering-repair-boundaries/v1"
    assert CASES["split"] == "public-development"


@pytest.fixture(scope="module")
def worker(tmp_path_factory: pytest.TempPathFactory) -> Path:
    rust = shutil.which("rustc")
    if rust is None:
        pytest.skip("the Rust toolchain is unavailable for the real cross-language controls")
    binary = tmp_path_factory.mktemp("architecture_worker") / "worker"
    subprocess.run([rust, "--edition=2024", "-D", "warnings", str(SOURCE), "-o", str(binary)], cwd=ROOT / "native",
                   check=True, capture_output=True, timeout=30)  # fmt: skip
    return binary


@pytest.mark.parametrize("case", CASES["native"], ids=lambda case: case["id"])
def test_python_and_rust_agree_on_fixed_contracts_and_distinguish_the_defect(worker: Path, case: dict[str, object]) -> None:
    request = str(case["id"])
    vectors = next(record["vectors"] for record in CASES["native"] if record["id"] == request)
    expected = [answer for _, answer in vectors]

    def observe(variant: str) -> list[str]:
        payload = "".join(f"{request}|{variant}|{fields}\n" for fields, _ in vectors)
        response = subprocess.run([str(worker)], input=payload, check=True, capture_output=True, text=True, timeout=5)
        return response.stdout.splitlines()

    assert observe("reference") == expected
    seeded = observe("seeded")
    assert len(seeded) == len(expected)
    assert seeded[0] != expected[0]
    assert seeded[1:] == expected[1:]


@pytest.mark.parametrize("seeded", (False, True), ids=("reference", "seeded"))
def test_mixed_reader_preserves_legacy_rows(seeded: bool) -> None:
    case = CASES["sql"]["mixed-reader"]
    with closing(sqlite3.connect(":memory:")) as db:
        db.execute("CREATE TABLE staged (id TEXT PRIMARY KEY, legacy TEXT NOT NULL, replacement TEXT)")
        db.executemany("INSERT INTO staged VALUES (?, ?, ?)", case["input"])
        statement = "SELECT id, COALESCE(replacement, legacy) FROM staged "
        if seeded:
            statement += "WHERE replacement IS NOT NULL "
        values = [list(row) for row in db.execute(statement + "ORDER BY id")]
        assert [row[0] for row in db.execute("SELECT id FROM staged ORDER BY id")] == ["a", "b", "c"]
    assert values == ([["b", "current"]] if seeded else case["expected"])


@pytest.mark.parametrize("seeded", (False, True), ids=("reference", "seeded"))
def test_late_event_cannot_undo_a_rollout(seeded: bool) -> None:
    case = CASES["sql"]["late-rollout-event"]
    with closing(sqlite3.connect(":memory:")) as db:
        db.execute("CREATE TABLE bindings (id TEXT PRIMARY KEY, generation INTEGER NOT NULL, stage TEXT NOT NULL)")
        db.executemany("INSERT INTO bindings VALUES (?, ?, ?)", case["input"])
        statement = """
            INSERT INTO bindings VALUES (?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET generation=excluded.generation, stage=excluded.stage
        """
        if not seeded:
            statement += " WHERE excluded.generation > bindings.generation"
        db.executemany(statement, case["events"])
        values = [list(row) for row in db.execute("SELECT * FROM bindings ORDER BY id")]
    assert values == ([["queue-a", 7, "retired"], ["queue-b", 2, "active"]] if seeded else case["expected"])
