from dataclasses import replace

import pytest

from scenographist_ml.design.experience_score import Beat, Cue, Edge, Story, Variant, audit, rehearse


def story() -> Story:
    rule = "use the side exit"
    arrival = Beat(
        id="entry",
        zone="vestibule",
        purpose="Orient",
        dwell=1,
        deadline=4,
        cues=tuple(Cue(id=channel, channel=channel, information=rule, expected_tick=1, actual_tick=1) for channel in ("audio", "caption", "image")),
        essential=frozenset({rule}),
        expected_actions=frozenset({"left", "right"}),
        edges=(Edge(action="left", target="left"), Edge(action="right", target="right")),
    )
    left = Beat(id="left", zone="corridor", purpose="Read", dwell=1, deadline=2, edges=(Edge(action="join", target="join"),), cues=())
    right = replace(left, id="right", zone="gallery")
    join = Beat(
        id="join",
        zone="landing",
        purpose="Choose exit or return",
        dwell=1,
        deadline=2,
        cues=(),
        edges=(Edge(action="exit", target="exit"), Edge(action="return", target="entry", returns=True)),
    )
    exit_ = Beat(id="exit", zone="door", purpose="Conclude", dwell=0, deadline=0, cues=(), edges=(), exit=True)
    return Story(entry="entry", beats=(arrival, left, right, join, exit_), required=frozenset({rule}))


STANDARD = Variant(id="standard", enabled=frozenset({"caption", "image", "audio", "light", "motion"}))
VARIANTS = (
    STANDARD,
    Variant(id="quiet", enabled=frozenset({"caption", "image", "light", "motion"})),
    Variant(id="captions-only", enabled=frozenset({"caption"})),
    Variant(id="reduced-motion", enabled=frozenset({"caption", "image", "audio", "light"})),
    Variant(id="seated", enabled=frozenset({"caption", "image", "audio"}), excluded_actions=frozenset({"left"})),
)


@pytest.mark.parametrize("variant", VARIANTS)
def test_advertised_paths(variant: Variant) -> None:
    plan = story()
    check = audit(plan, variant, active=True)
    assert not check.findings
    assert check.exit_states and not check.unresolved
    assert check.max_sync_error_ticks == 0
    for branch in ("left", "right"):
        if branch in variant.excluded_actions:
            continue
        alternate = "right" if branch == "left" else "left"
        if alternate in variant.excluded_actions:
            alternate = branch
        trace = (
            "arrive",
            "hold",
            "dwell",
            "go",
            "dwell",
            branch,
            "dwell",
            "join",
            "dwell",
            "return",
            "dwell",
            alternate,
            "dwell",
            "join",
            "dwell",
            "exit",
            "dwell",
        )
        assert rehearse(plan, variant, trace[:3], active=True).held
        state = rehearse(plan, variant, trace, active=True)
        assert state.beat == "exit" and state.available == plan.required and state.returns == 1
        assert rehearse(plan, variant, trace, active=False).beat == ""
    assert not audit(plan, variant, active=False).exit_states


def test_seeded_defects_with_shortest_witnesses() -> None:
    plan = story()
    entry, left, right, join, exit_ = plan.beats
    audio, subtitle, _ = entry.cues
    scenarios = (
        (replace(plan, beats=(replace(entry, edges=entry.edges[:1]), left, right, join, exit_)), STANDARD, "missed trigger", ("arrive", "dwell")),
        (
            replace(plan, beats=(replace(entry, cues=(replace(audio, repeat_on_return=True), subtitle)), left, right, join, exit_)),
            STANDARD,
            "repeated cue",
            ("arrive", "dwell", "left", "dwell", "join", "dwell", "return", "dwell"),
        ),
        (
            replace(plan, beats=(entry, left, right, join)),
            STANDARD,
            "disconnected transition",
            ("arrive", "dwell", "left", "dwell", "join", "dwell", "exit"),
        ),
        (
            replace(plan, beats=(replace(entry, cues=(replace(subtitle, actual_tick=6),)), left, right, join, exit_)),
            VARIANTS[2],
            "late cue",
            ("arrive", "dwell"),
        ),
        (
            replace(plan, beats=(replace(entry, cues=(audio,)), left, right, join, exit_)),
            VARIANTS[1],
            "missing beat information",
            ("arrive", "dwell"),
        ),
    )
    for edited, variant, code, trace in scenarios:
        result = audit(edited, variant, active=True)
        assert next(finding.trace for finding in result.findings if finding.code == code) == trace
    repeated = scenarios[1][0]
    twice = ("arrive", "dwell", "left", "dwell", "join", "dwell", "return", "dwell", "right", "dwell", "join", "dwell", "return", "dwell")
    assert rehearse(repeated, STANDARD, twice, active=True).returns == 2
    assert audit(scenarios[3][0], VARIANTS[2], active=True).max_sync_error_ticks == 5


def test_exploration_cap_and_ambiguous_trigger() -> None:
    plan = story()
    capped = audit(plan, STANDARD, active=True, cap=2)
    assert capped.reachable == 3 and capped.unresolved == 1 and not capped.exit_states
    assert all(finding.code != "unreachable exit" for finding in capped.findings)
    entry, *rest = plan.beats
    with pytest.raises(ValueError, match="contradictory"):
        audit(replace(plan, beats=(replace(entry, edges=(entry.edges[0], entry.edges[0])), *rest)), STANDARD, active=True)
