import json
import os
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import replace
from hashlib import sha256
from itertools import product
from pathlib import Path
from typing import NotRequired, TypedDict

import pytest

from scenographist_ml.design.layouts.oracle import check
from scenographist_ml.design.layouts.programme import Point, Programme
from scenographist_ml.design.layouts.search import study
from scenographist_ml.errors import Refusal
from scenographist_ml.planner.solver import NativeSolver, Solver

from .fixtures import SCENES, authored, mirrored


def still() -> None:
    pass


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


@pytest.fixture(scope="module")
def worker() -> Iterator[Solver]:
    root = Path(__file__).resolve().parents[4]
    path = root / "contracts/experience/design/layouts/native-witnesses.v1.json"
    chosen, record = os.environ.get("SCENO_NATIVE"), os.environ.get("SCENO_LAYOUT_RECORD")
    solver = RecordedSolver(Path(record) if record else path, Path(chosen) if chosen else None, bool(record))
    yield solver
    solver.save()


def enumerated(programme: Programme) -> set[tuple[tuple[str, str], ...]]:
    """Independent catalogue enumeration for these fixed input fixtures."""
    found = set()
    for locations in product(*(b.sites or (b.start,) for b in programme.blocks)):
        f, s, q, a = locations
        # All authored footprints are inside their half; both openings and their approaches are clear.
        if sum((u - v) ** 2 for u, v in zip(q, a, strict=True)) > 2800**2:
            continue
        if f == (4500, 3300) and s == (4700, 4700):
            # The objects are separate and the line from z=1500 ends before the scenery.
            assert s[1] - f[1] > 1050
        found.add(
            tuple(
                sorted(
                    (left, right)
                    for left, right, u, v in (
                        ("focus", "scenery", f, s),
                        ("anchor", "support", a, q),
                        ("focus", "support", f, q),
                        ("anchor", "focus", a, f),
                        ("anchor", "scenery", a, s),
                        ("scenery", "support", s, q),
                    )
                    if sum((x - z) ** 2 for x, z in zip(u, v, strict=True)) <= 3000**2
                )
            )
        )
    return found


@pytest.mark.parametrize("name", SCENES)
def test_distinct_topologies_against_catalogue_and_native(worker: Solver, name: str) -> None:
    programme = authored(name)
    found = study(programme, worker, expected_revision=7, seed=14, cap=16, stop=still)
    assert found.status == "alternatives"
    assert found.evaluated == 8 and not found.bounded
    assert len({option.topology for option in found.options}) >= 2
    assert {option.topology for option in found.options} == enumerated(programme)
    assert found == study(programme, worker, expected_revision=7, seed=14, cap=16, stop=still)
    for option in found.options:
        assert option.native_confirmation and option.native_question
        assert option.views and option.section["ceilingMm"] == programme.ceiling
        assert all(move["id"] != "anchor" for move in (*option.operations, *option.undo))
        assert [move["id"] for move in option.undo] == [move["id"] for move in reversed(option.operations)]


def test_mixed_constraints_and_fixed_proof(worker: Solver) -> None:
    programme = authored("gallery")
    single = replace(programme, blocks=tuple(replace(b, sites=b.sites[:1]) for b in programme.blocks))
    one = study(single, worker, expected_revision=7, seed=14, cap=16, stop=still)
    assert one.status == "alternatives" and one.evaluated == 1 and len(one.options) == 1
    impossible = replace(programme, openings=(replace(programme.openings[0], width=600), programme.openings[1]))
    result = study(impossible, worker, expected_revision=7, seed=14, cap=16, stop=still)
    assert (result.status, result.evaluated, result.options) == ("infeasible", 0, ())
    assert (result.witness[0].ids, result.witness[0].required_mm, result.witness[0].measured_mm) == (("circulation", "entry"), 850, 600)
    unmeasured = replace(programme, openings=(replace(programme.openings[0], width=None), programme.openings[1]))
    result = study(unmeasured, worker, expected_revision=7, seed=14, cap=16, stop=still)
    assert result.status == "exhausted" and result.witness[0].rule == "opening-undecided"
    low = replace(programme, openings=(replace(programme.openings[0], clear_height=1900), programme.openings[1]))
    result = study(low, worker, expected_revision=7, seed=14, cap=16, stop=still)
    assert result.status == "infeasible" and result.witness[0].rule == "opening-too-low"
    no_height = replace(programme, openings=(replace(programme.openings[0], clear_height=None), programme.openings[1]))
    result = study(no_height, worker, expected_revision=7, seed=14, cap=16, stop=still)
    assert result.status == "exhausted" and result.witness[0].rule == "opening-height-undecided"
    assert study(replace(programme, measured=False), worker, expected_revision=7, seed=14, cap=16, stop=still).status == "unmeasured"
    assert study(programme, worker, expected_revision=6, seed=14, cap=16, stop=still).status == "stale"
    assert study(programme, worker, expected_revision=7, seed=14, cap=1, stop=still).bounded
    with pytest.raises(Refusal, match="BUDGET_REFUSED"):
        study(programme, worker, expected_revision=7, seed=14, cap=257, stop=still)


def test_mirror_preserves_the_topology_set(worker: Solver) -> None:
    programme = authored("film-set")
    first = study(programme, worker, expected_revision=7, seed=14, cap=16, stop=still)
    second = study(mirrored(programme), worker, expected_revision=7, seed=14, cap=16, stop=still)
    assert first.programme != second.programme
    assert [(a.topology, a.preference_loss, a.movement_mm2) for a in first.options] == [
        (a.topology, a.preference_loss, a.movement_mm2) for a in second.options
    ]


def test_a_strong_preference_cannot_block_a_required_route(worker: Solver) -> None:
    programme = authored("gallery")
    blocked = (10000, 3300)
    focus = programme.blocks[0]
    preference = replace(programme.preferences[0], at=blocked, weight=1000)
    programme = replace(
        programme, blocks=(replace(focus, sites=(*focus.sites, blocked)), *programme.blocks[1:]), preferences=(preference, *programme.preferences[1:])
    )
    found = study(programme, worker, expected_revision=7, seed=14, cap=16, stop=still)
    assert found.status == "alternatives" and found.evaluated == 12
    assert all(next(b for b in a.blockout if b["id"] == "focus")["boundsMm"] != [9400, 2800, 10600, 3800] for a in found.options)


def test_oracle_witnesses_locks_routes_bounds_and_occlusion() -> None:
    programme = authored("black-box")
    start = {b.id: b.start for b in programme.blocks}
    assert check(programme, start) == ()
    assert any(w.rule == "locked" for w in check(programme, {**start, "anchor": (6500, 9500)}))
    assert any(w.rule == "bounds" for w in check(programme, {**start, "support": (0, 7500)}))
    assert any(w.rule == "route-obstruction" and w.ids[0] == "alternate-clear" for w in check(programme, {**start, "support": (10000, 7500)}))
    blocked: Mapping[str, Point] = {**start, "scenery": (5450, 2200)}
    assert any(w.rule == "occlusion" and w.ids[-1] == "scenery" for w in check(programme, blocked))
