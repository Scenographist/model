from dataclasses import replace

import pytest

from scenographist_ml.data.scene import TICKS_PER_SECOND as TICK
from scenographist_ml.dimensions.projection.chain import Rigid
from scenographist_ml.dimensions.projection.route import Branch
from scenographist_ml.dimensions.scenarios import (
    INPUTS,
    Access,
    Authored,
    Change,
    Cue,
    Gate,
    SightProbe,
    VariantChoice,
    compare,
)
from scenographist_ml.dimensions.schema.model import Variant
from scenographist_ml.errors import Refusal
from scenographist_ml.planner.baseline import Revision

SOURCE = "d" * 64
REF = Revision("gallery", 7, SOURCE)
ACCESS = Access("project-1", "inspect", "take-1", REF, "a" * 64, 900, INPUTS, INPUTS)
AXIS = Variant("visitor-mode", "Visitor mode", ("standard", "quiet"), None, "known", ())
STANDARD = VariantChoice("standard")
QUIET = VariantChoice("quiet")
AT = 12 * TICK


def authored(name: str = "gallery", width: int = 3, length: int = 4) -> Authored:
    ref = replace(REF, scene=name)
    route = Branch("main", "station", "world", ((0.0, 0.0, 0.0), (float(width), 0.0, 0.0), (float(width), 0.0, float(length))), SOURCE)
    plan = Rigid("sheet", "paper", "world", ((1.0, 0.0, 0.0), (0.0, 0.0, 1.0)), 50.0, (0.0, 0.0, 0.0), SOURCE)
    section = Rigid("section", "section-page", "world", ((1.0, 0.0, 0.0), (0.0, 1.0, 0.0)), 50.0, (0.0, 0.0, 0.0), SOURCE)
    return Authored(
        ref,
        "project-1",
        "take-1",
        route,
        plan,
        1_000,
        1_000,
        1_600,
        0,
        "neutral",
        Cue(AT, True, "spoken", "caption", ("spoken", "caption")),
        SightProbe(2_000, 800, 1_100, 1_300),
        section,
    )


def gate(access: Access = ACCESS) -> Gate:
    return Gate(access, lambda: access, lambda: 100)


def test_wall_move_invalidates_dependencies_and_keeps_absolute_timing() -> None:
    result = compare(authored(), AXIS, STANDARD, VariantChoice("standard", Change("partition", 1_500)), AT, gate=gate())
    assert result.before["plan"].value == (20.0, 0.0)
    assert result.after["plan"].value == (30.0, 0.0)
    assert result.after["world"].value == (1_500, 0, 0)
    assert result.before["route-time"].value == result.after["route-time"].value == 7 * TICK
    assert result.before["absolute-cue"].value == result.after["absolute-cue"].value == AT
    assert result.before["sightline"].value is False
    assert result.after["sightline"].value is True
    assert (result.after["acoustics"].status, result.after["occupancy"].value) == ("unavailable", None)
    # Independently enumerated effects of a partition edit.
    assert result.after["section"].value == (30.0, 0.0)
    assert {row.target for row in result.trace} == {"plan", "world", "section", "volume", "sightline", "acoustics", "camera"}
    assert len(result.trace) == 7


@pytest.mark.parametrize(("name", "width", "length"), [("gallery", 3, 4), ("stage", 4, 3), ("exhibition", 3, 5)])
def test_every_public_value_matches_a_full_replay_in_both_orders(name: str, width: int, length: int) -> None:
    scene = authored(name, width, length)
    allowed = gate(replace(ACCESS, revision=scene.revision))
    for edit in (
        QUIET,
        *(
            VariantChoice("standard", change)
            for change in (
                Change("partition", 1_500),
                Change("arrival", TICK),
                Change("eye-height", 900),
                Change("grade", "cool"),
            )
        ),
    ):
        incremental = compare(scene, AXIS, STANDARD, edit, AT, gate=allowed)
        full = compare(scene, AXIS, STANDARD, edit, AT, gate=allowed, incremental=False)
        reversed_pair = compare(scene, AXIS, edit, STANDARD, AT, gate=allowed)
        assert (incremental.before, incremental.after, incremental.trace) == (full.before, full.after, full.trace)
        assert (incremental.before, incremental.after) == (reversed_pair.after, reversed_pair.before)
        assert incremental.computed <= full.computed
        assert len({row.target for row in incremental.trace}) == len(incremental.trace)
        assert incremental.after["route-length"].value == (width + length) * 1_000
    same = compare(scene, AXIS, QUIET, QUIET, AT, gate=allowed)
    assert same.before == same.after and same.trace == ()
    quiet = compare(scene, AXIS, STANDARD, QUIET, AT, gate=allowed)
    assert quiet.after["cue-channel"].value == "caption"
    assert quiet.after["absolute-cue"].value == AT
    assert [row.target for row in quiet.trace] == ["cue-channel"]


def test_only_permitted_cues_change_and_grade_has_no_physical_effect() -> None:
    scene = authored()
    locked_cue = replace(scene, cue=replace(scene.cue, allowed=("spoken",)))
    assert compare(locked_cue, AXIS, STANDARD, QUIET, AT, gate=gate()).after["cue-channel"].value == "spoken"
    result = compare(scene, AXIS, STANDARD, VariantChoice("standard", Change("grade", "warm")), AT, gate=gate())
    assert [row.target for row in result.trace] == ["media-grade"]


def test_withheld_sources_expose_no_delta_value_or_provenance() -> None:
    allowed = gate(replace(ACCESS, readable=INPUTS - {"partition"}, editable=INPUTS - {"partition"}))
    a = compare(authored(), AXIS, STANDARD, QUIET, AT, gate=allowed)
    b = compare(replace(authored(), partition_mm=1_900), AXIS, STANDARD, QUIET, AT, gate=allowed)
    assert a == b
    assert a.after["plan"].status == "withheld"
    assert (a.after["plan"].value, a.after["plan"].sources, a.after["plan"].uncertainty) == (None, (), None)
    with pytest.raises(Refusal, match="EDIT_REFUSED"):
        compare(authored(), AXIS, STANDARD, VariantChoice("standard", Change("partition", 1_500)), AT, gate=allowed)


def test_budget_scope_cancellation_and_expiry_are_checked() -> None:
    for before, after in ((STANDARD, QUIET), (QUIET, STANDARD)):
        with pytest.raises(Refusal, match="SCENARIO_BUDGET"):
            compare(authored(), AXIS, before, after, AT, gate=gate(), budget=4)
    calls = iter((ACCESS, replace(ACCESS, policy="b" * 64)))
    with pytest.raises(Refusal, match="STALE_SCOPE"):
        compare(authored(), AXIS, STANDARD, QUIET, AT, gate=Gate(ACCESS, lambda: next(calls), lambda: 100))
    with pytest.raises(Refusal, match="SCOPE_EXPIRED"):
        compare(authored(), AXIS, STANDARD, QUIET, AT, gate=Gate(ACCESS, lambda: ACCESS, lambda: 900))
    with pytest.raises(Refusal, match="VARIANT_REFUSED"):
        compare(authored(), AXIS, STANDARD, VariantChoice("unheard-of"), AT, gate=gate())

    def stop() -> None:
        raise Refusal("CANCELLED", "the preview was superseded")

    with pytest.raises(Refusal, match="CANCELLED"):
        compare(authored(), AXIS, STANDARD, QUIET, AT, gate=gate(), stop=stop)


def test_partition_projection_keeps_the_authored_height_and_offset() -> None:
    base = authored()
    assert base.plan is not None
    scene = replace(base, plan=replace(base.plan, reach=(1.0, -1.0)), partition_yz_mm=(100, 500))
    result = compare(scene, AXIS, STANDARD, VariantChoice("standard", Change("partition", 1_500)), AT, gate=gate())
    assert result.before["world"].value == (1_000, 100, 500)
    assert result.after["world"].value == (1_500, 100, 500)
    assert result.after["plan"].value == (30, 10)
    assert result.after["section"].reason == "OFF_THE_DRAWING"


def test_route_purpose_restricts_length_and_travel_time() -> None:
    base = authored()
    scene = replace(base, route=replace(base.route, purposes=("survey",)))
    result = compare(scene, AXIS, STANDARD, QUIET, AT, gate=gate())
    for side in (result.before, result.after):
        assert side["route-length"].reason == "PURPOSE_REFUSED"
        assert side["route-length"].value is None
        assert side["route-time"].value is None


def test_a_sheet_in_another_world_frame_has_no_plan_value() -> None:
    base = authored()
    assert base.plan is not None
    scene = replace(base, plan=replace(base.plan, target="gltf:local"))
    result = compare(scene, AXIS, STANDARD, QUIET, AT, gate=gate())
    assert result.before["plan"].value is None
    assert result.before["plan"].reason == "WRONG_FRAME"
