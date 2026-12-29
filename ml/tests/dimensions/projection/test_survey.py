import math
import random
from typing import Any

import pytest

from scenographist_ml.dimensions.projection.chain import Point
from scenographist_ml.dimensions.projection.report import INPUT, load
from scenographist_ml.dimensions.projection.survey import Mark, Survey, survey

from .test_chain import close, code

CASE = load("cases.v1.json")["survey"]


def mark(c: dict[str, Any]) -> Mark:
    return Mark(c["id"], (float(c["drawing"][0]), float(c["drawing"][1])), (float(c["site"][0]), float(c["site"][1])))


A, B = (mark(c) for c in CASE["controls"])
CHECK, CONFLICT = mark(CASE["check"]), mark(CASE["conflicting"])


def fit(*checks: Mark, controls: tuple[Mark, Mark] = (A, B), tolerance: float = 0.05, error: float = 0.0, mirrored: bool = False) -> Survey:
    return survey("site", "drawing", "scene-floor", controls, checks, tolerance=tolerance, error=error, input=INPUT, mirrored=mirrored)


def test_two_controls_and_a_checkpoint_give_the_hand_worked_place() -> None:
    s = fit(CHECK)
    assert (s.status, s.step is not None) == ("within-tolerance", True)
    assert s.residuals["c"] == pytest.approx(0, abs=1e-12)
    assert s.step
    assert s.step.scale == pytest.approx(CASE["metresPerUnit"])
    there = s.step.forward(Point("drawing", tuple(map(float, CASE["ask"]))))
    assert close(there.at, CASE["gives"])
    assert close(s.step.back(there).at, CASE["ask"], 1e-9)


def test_a_checkpoint_that_disagrees_rejects_the_drawing_and_keeps_every_residual() -> None:
    s = fit(CHECK, CONFLICT)
    assert (s.status, s.step) == ("rejected", None)
    assert s.residuals == {"c": pytest.approx(0, abs=1e-12), "d": pytest.approx(CASE["conflictMetres"])}


def test_a_sheet_scanned_from_its_back_is_named_and_not_turned_over() -> None:
    # On the other side of the line between the controls.
    back = Mark("c", CHECK.drawing, (12.0, 20.0))
    s = fit(back)
    assert (s.status, s.step) == ("mirrored", None)
    assert s.residuals["c"] == pytest.approx(4)
    told = fit(back, mirrored=True)
    assert told.step
    assert close(told.step.forward(Point("drawing", (25.0, 25.0))).at, [11, 21])


def test_a_checkpoint_has_to_be_able_to_disagree() -> None:
    assert code(fit) == "CHECKPOINT_MISSING"
    assert code(lambda: fit(A)) == "CHECKPOINT_MISSING"
    assert code(lambda: fit(Mark("c", (50.0, 0.0), (10.0, 22.0)))) == "CHECKPOINT_ON_THE_LINE"
    assert code(lambda: fit(CHECK, controls=(A, Mark("b", A.drawing, B.site)))) == "CONTROLS_REFUSED"
    assert code(lambda: fit(CHECK, tolerance=0.0)) == "TOLERANCE_REFUSED"
    assert code(lambda: fit(Mark("c", (math.nan, 1.0), (0.0, 0.0)))) == "NUMBER_REFUSED"


def test_the_stated_error_holds_far_from_the_controls_too() -> None:
    r = random.Random(3)  # noqa: S311
    told = fit(CHECK, error=0.02).step
    assert told
    # On a control it is the error of that control. Four lengths away it is much more.
    assert told.off((0.0, 0.0)) == pytest.approx(0.02)
    assert told.off((400.0, 0.0)) == pytest.approx(0.14)
    worst = 0.0
    for _ in range(4000):
        moved = []
        for m in (A, B):
            a = r.uniform(0, math.tau)
            moved.append(Mark(m.id, m.drawing, (m.site[0] + 0.02 * math.cos(a), m.site[1] + 0.02 * math.sin(a))))
        true = fit(CHECK, controls=(moved[0], moved[1]), tolerance=1.0).step
        assert true
        at = Point("drawing", (r.uniform(-300, 300), r.uniform(-300, 300)))
        got = told.forward(at)
        off = math.dist(got.at, true.forward(at).at)
        assert off <= got.error + 1e-12
        worst = max(worst, off / got.error)
    # And it is not far too large either.
    assert worst > 0.95
