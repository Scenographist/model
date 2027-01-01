"""Live or replayed native projection witnesses shared by the layout tests."""

import json
import os
from collections.abc import Callable, Iterator, Sequence
from hashlib import sha256
from pathlib import Path
from typing import NotRequired, TypedDict

import pytest

from scenographist_ml.planner.solver import NativeSolver, Solver


class Receipt(TypedDict):
    source: str
    answers: dict[str, str]
    programSha256: NotRequired[str]


class RecordedSolver:
    name = "recorded-native-layout"

    def __init__(self, path: Path, binary: Path | None, record: bool) -> None:
        self.path, self.record = path, record
        self.native = NativeSolver(binary, sha256(binary.read_bytes()).hexdigest()) if binary else None
        assert self.native or not self.record, "recording needs a live native solver"
        self.receipt: Receipt = json.loads(path.read_text()) if not record else {"source": "sceno-native", "answers": {}}
        self.answers: dict[str, str] = self.receipt["answers"]
        self.sha256: str = self.native.sha256 if self.native else self.receipt["programSha256"]

    def ask(self, operation: int, texts: Sequence[bytes], check: Callable[[], None]) -> bytes:
        check()
        key = " ".join([str(operation), *(sha256(text).hexdigest() for text in texts)])
        if self.native:
            text = self.native.ask(operation, texts, check).decode()
            if self.record:
                assert self.answers.setdefault(key, text) == text
            else:
                assert self.answers[key] == text
        return self.answers[key].encode()

    def save(self) -> None:
        if self.record:
            self.receipt["programSha256"] = self.sha256
            self.path.write_text(json.dumps(self.receipt, sort_keys=True, indent=1) + "\n")


@pytest.fixture(scope="session")
def worker() -> Iterator[Solver]:
    root = Path(__file__).resolve().parents[4]
    path = root / "contracts/experience/design/layouts/native-witnesses.v1.json"
    chosen, record = os.environ.get("SCENO_NATIVE"), os.environ.get("SCENO_LAYOUT_RECORD")
    solver = RecordedSolver(Path(record) if record else path, Path(chosen) if chosen else None, bool(record))
    yield solver
    solver.save()
