"""Small pinhole fixtures and admission failures independent of the footprint implementation."""

from dataclasses import replace

import numpy as np
import pytest

from scenographist_ml.errors import Refusal
from scenographist_ml.evaluation import registered_scene as r
from scenographist_ml.vision.correspondence.footprint import TILE_QUERIES, checked_witness, refine, tiles
from scenographist_ml.vision.correspondence.match import N, carry
from scenographist_ml.vision.correspondence.views import Array, Noise, View, admit

from .scenes import CONTRACT, opaque, scene


def edge(shift: float = 0.6) -> tuple[View, View, Array]:
    depth = np.full((4, 4), 2.0)
    owner = np.ones((4, 4), dtype=int)
    a = View(
        "fixture", "revision", "source", 4, 4, (1.0, 2.0, 2.0), np.eye(3), np.zeros(3), 0.01,
        depth, owner, {1: "rear", 2: "screen"}, {1: "opaque", 2: "opaque"}, Noise(), "compare", "grant",
    )  # fmt: skip
    foreground = replace(
        a, sha256="target", place=np.array([-shift, 0, 0]),
        depth=np.where(np.indices((4, 4))[1] >= 2, 1.0, depth),
        object=np.where(np.indices((4, 4))[1] >= 2, 2, owner),
    )  # fmt: skip
    return a, foreground, np.array([[1.5, 1.5]])


@pytest.mark.parametrize(("shift", "column", "verdict"), [(0.2, 1.6, "seen"), (0.6, 1.8, "AT_AN_EDGE")])
def test_subpixel_depth_jump(shift: float, column: float, verdict: str) -> None:
    a, b, q = edge(shift)
    baseline = carry(a, b, q)
    # The target is translated by shift, the rear plane is at 2 m, and fx is 1.
    assert baseline.landed.pixel[0] == pytest.approx((column, 1.5))
    assert baseline.state[0] == N["seen"]
    assert bool(baseline.edge[0])
    assert refine(b, baseline).state[0] == N[verdict]


def test_last_tile_and_object_identity() -> None:
    a, b, q = edge()
    results = list(tiles(a, b, np.repeat(q, TILE_QUERIES + 1, axis=0)))
    assert [part.start for part, _ in results] == [0, TILE_QUERIES]
    assert [len(row.state) for _, row in results] == [TILE_QUERIES, 1]
    assert all((row.state == N["AT_AN_EDGE"]).all() for _, row in results)
    remapped = replace(b, object=np.where(b.object == 1, 7, 8), names={7: "rear", 8: "screen"}, surfaces={7: "opaque", 8: "opaque"})
    shuffled = carry(a, remapped, q)
    assert shuffled.state[0] != N["seen"]
    assert refine(remapped, shuffled).state[0] == shuffled.state[0]


def test_swapped_depth_units_and_wrong_ids_fail_admission() -> None:
    s = scene("doorway")
    real = r.analytic(s, 320, 240)
    assert real.depth is not None and real.object is not None
    wrong_ids = np.where(real.object == 2, 3, np.where(real.object == 3, 2, real.object))

    def reject(sample: r.Capture) -> None:
        with pytest.raises(Refusal, match="NOT_REGISTERED"):
            admit(CONTRACT, s, lambda: sample, lambda _: "grant", purpose="compare", surfaces=opaque(s))

    reject(replace(real, depth=1000 * real.depth))
    reject(replace(real, object=wrong_ids))


def granted(_: str) -> str:
    return "grant"


def test_released_witness_abstains_and_binds_intrinsics_and_rights() -> None:
    a, b, _ = edge()
    result = checked_witness(a, b, 1.5, 1.5, rights=(granted, granted), current=lambda: (a, b)).to_json()
    assert result["reason"] == "AT_AN_EDGE"
    assert result["worldMetres"] is None and result["lands"] is None

    with pytest.raises(Refusal, match="STALE_WITNESS"):
        checked_witness(a, b, 1.5, 1.5, rights=(granted, granted), current=lambda: (a, replace(b, lens=(2.0, 2.0, 2.0))))
    with pytest.raises(Refusal, match="STALE_WITNESS"):
        checked_witness(a, b, 1.5, 1.5, rights=(granted, granted), current=lambda: (a, replace(b, revision="new")))
    with pytest.raises(Refusal, match="STALE_WITNESS"):
        checked_witness(a, b, 1.5, 1.5, rights=(granted, granted), current=lambda: (a, replace(b, purpose="layout")))
    grant = iter(("grant", None))
    with pytest.raises(Refusal, match="STALE_WITNESS"):
        checked_witness(a, b, 1.5, 1.5, rights=(granted, lambda _: next(grant)), current=lambda: (a, b))


def test_denied_view_never_calls_release() -> None:
    a, b, _ = edge()

    def unopened() -> tuple[View, View]:
        pytest.fail("release callback ran for a denied view")

    with pytest.raises(Refusal, match="NOT_AUTHORIZED"):
        checked_witness(a, b, 1.5, 1.5, rights=(granted, lambda _: None), current=unopened)


@pytest.mark.parametrize(("surface", "reason"), [("mirror", "MIRROR"), ("translucent", "SEEN_THROUGH")])
def test_unsupported_surface_is_preserved(
    surface: str,
    reason: str,
) -> None:
    a, b, q = edge()
    original = carry(replace(a, surfaces={1: "mirror" if surface == "mirror" else "translucent"}), b, q)
    assert refine(b, original).state[0] == N[reason]
