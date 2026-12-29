"""Light through clear things: the ledger against rooms that are made again, and the program against fractions."""

import json
import os
from collections import Counter
from collections.abc import Iterator
from dataclasses import replace
from fractions import Fraction
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.canonical import digest_of, sha256_hex
from scenographist_ml.curriculum import glass
from scenographist_ml.curriculum.domains import DOMAINS
from scenographist_ml.curriculum.twins import Case, cases
from scenographist_ml.data.scene import Constraint, Scene, SceneObject, eye, in_the_way
from scenographist_ml.data.schema import judge
from scenographist_ml.errors import Refusal

CONTRACTS = Path(__file__).resolve().parents[3] / "contracts/evaluation"
LEDGER: Any = json.loads((CONTRACTS / "glass-visibility/ledger.v1.json").read_text())
MANIFEST: Any = json.loads((CONTRACTS / "domain-curriculum/manifest.v1.json").read_text())
PROGRAM = os.environ.get("SCENO_NATIVE")


@pytest.fixture(scope="module")
def program() -> Iterator[glass.Program]:
    if not PROGRAM:
        pytest.skip("set SCENO_NATIVE to native/target/release/sceno-native")
    path = Path(PROGRAM)
    with glass.Program(path, sha256_hex(path.read_bytes())) as p:
        yield p


def entries(of: str) -> list[Any]:
    return [e for e in LEDGER["entries"] if e["of"] == of]


def thing(i: str, x: float, material: str | None = None, kind: str = "box", size: tuple[float, float, float] = (0.02, 2.0, 2.0)) -> SceneObject:
    return SceneObject(i, None, i, "set", "", kind, {}, (x, 1.0, 0.0), size, (0.0, 0.0, 0.0), material=material)


def scene(*between: SceneObject) -> Scene:
    ends = (thing("a", -4.0, size=(0.2, 0.2, 0.2)), thing("b", 4.0, size=(0.2, 0.2, 0.2)))
    return Scene("s", 3, "architecture", (10.0, 10.0, 4.0), (*ends, *between))


def test_the_ledger_belongs_to_the_manifest_and_holds_everything() -> None:
    assert digest_of({k: v for k, v in LEDGER.items() if k != "sha256"}) == LEDGER["sha256"]
    assert LEDGER["manifestSha256"] == MANIFEST["sha256"] and LEDGER["labels"] == "unchanged"
    two = MANIFEST["twoWaysToMeasure"]
    assert LEDGER["edits"] == two["edits"] == sum(o["edits"] for o in LEDGER["outcomes"]) == 5922
    assert len(entries("rules-against-labels")) == two["disagreements"] == 68
    assert {e["reason"] for e in entries("rules-against-labels")} == {"only-clear-things-on-the-line"}
    split = {e["id"]: e["split"] for e in MANIFEST["entries"]}
    for e in LEDGER["entries"]:
        assert e["split"] == split[e["sample"]]
        # The edits of a held-out room are not told, here as little as in the manifest.
        if e["of"] != "glass-twin":
            assert ("evidence" in e) is (e["split"] != "test")
            assert "evidence" not in e or digest_of(e["evidence"]) == e["evidenceSha256"]


def test_the_right_edit_of_every_glass_twin_was_refused_and_is_allowed() -> None:
    twins = entries("glass-twin")
    assert {e["sample"] for e in twins} == {e["id"] for e in MANIFEST["entries"] if e["change"] == "material"} and len(twins) == 48
    assert all(e["rightEdit"] == {"rules": False, "native": "allowed"} for e in twins)


def test_nothing_is_certified_without_a_statement_and_no_pane_lets_a_body_through() -> None:
    allowed = [o for o in LEDGER["outcomes"] if o["native"] == "allowed"]
    assert all(o["label"] for o in allowed)
    for o in LEDGER["lineOutcomes"]:
        assert o["withoutStatements"] == "unknown" or (o["free"] and o["rules"])
        assert o["native"] == "unknown" or (o["native"] == "visible") is o["free"]
    assert LEDGER["panes"]["onLines"] == LEDGER["panes"]["stopABody"] == 168


@pytest.mark.parametrize("domain", DOMAINS)
def test_the_evidence_is_there_again_without_the_program(domain: str) -> None:
    """From the first room of a field: what hides, what is clear, and what each of the two said."""
    glassy: Case = next(c for c in cases(domain, 0) if c.change == "material")
    differ = set(glassy.by_rules) ^ set(glassy.decision.allowed)
    told = [e for e in entries("rules-against-labels") if e["sample"] == glassy.sample.id]
    assert len(told) == len(differ) > 0
    by_id = {c.id: c for c in glassy.sample.task.candidates}
    (line,) = [r for r in glassy.sample.task.constraints if r.kind == "sightline"]
    for i in differ:
        after = judge(glassy.sample.task, by_id[i]).after
        assert after is not None
        a, b = (after.by_id()[o] for o in line.objects)
        found = glass.analytic(after, a, b)
        assert found.free and found.clear and not found.touched
        assert sorted(in_the_way(after, a, b)) == sorted(o for o, _ in found.clear)
        for e in told:
            if e["split"] != "test" and e["evidence"]["candidate"] == i:
                (own,) = [x for x in e["evidence"]["lines"] if x["rule"] == "sightline"]
                assert [c["id"] for c in own["exact"]["clear"]] == [o for o, _ in found.clear] and own["exact"]["hides"] == []


def test_fractions_round_nothing() -> None:
    a, b = scene().objects
    pane = replace(thing("p", 0.3), size=(0.1, 2.0, 2.0))
    # 0.1 and 0.3 are no whole parts of two. The line goes from -4 to 4.
    assert glass.crossed(a, b, pane) == glass.Crossed(Fraction(425, 800), Fraction(435, 800), through=True)
    beside = replace(pane, position=(0.3, 2.0, 0.0))
    assert glass.crossed(a, b, beside) == glass.Crossed(Fraction(425, 800), Fraction(435, 800), through=False)
    assert glass.crossed(a, b, replace(pane, position=(0.3, 2.0000001, 0.0))) is None
    turned = replace(pane, size=(4.0, 0.1, 2.0), rotation=(0.0, 90.0, 0.0))
    assert glass.crossed(a, b, turned) == glass.crossed(a, b, replace(pane, size=(0.1, 4.0, 2.0)))
    with pytest.raises(Refusal):
        glass.crossed(a, b, replace(pane, rotation=(0.0, 30.0, 0.0)))


def test_the_program_sees_through_what_is_clear_and_stops_at_what_is_not(program: glass.Program) -> None:
    def say(*between: SceneObject, stated: bool = True) -> tuple[str, list[str]]:
        s = scene(*between)
        (one,) = glass.look(program, s, [s.objects[:2]], stated=stated)  # type: ignore[list-item]
        return one.verdict, [m["id"] for m in one.met]

    clear, wall = thing("clear", 0.0, "clear glass"), thing("wall", 2.0)
    assert say() == ("visible", [])
    assert say(clear) == ("visible", ["clear"])
    assert say(clear, stated=False) == ("unknown", ["clear"])
    # What stands behind the pane hides as before, also when the pane is one of two.
    assert say(clear, thing("second", 1.0, "clear acrylic"), wall) == ("occluded", ["clear", "second", "wall"])
    # A name that is nearly the right one is not it.
    assert say(thing("x", 0.0, "Clear Glass"))[0] == say(thing("x", 0.0, "frosted glass"))[0] == "occluded"
    # A zone takes up no room.
    assert say(thing("zone", 0.0, kind="volume", size=(3.0, 3.0, 3.0))) == ("visible", [])
    a, b = scene().objects
    assert glass.stopped(program, a, b, clear) and not glass.stopped(program, a, b, replace(clear, position=(0.0, 1.0, 3.0)))


def test_an_opaque_thing_behind_the_glass_takes_the_answer_back(program: glass.Program) -> None:
    """In the first room of each field: the edit that light made right is wrong again with a post behind the glass."""
    for domain in DOMAINS:
        glassy = next(c for c in cases(domain, 0) if c.change == "material")
        own = [e for e in glass.edits(program, glassy) if e.label and not e.rules]
        assert own and all(e.native == "allowed" and e.panes == e.stopping > 0 for e in own)
        for e in own:
            (x,) = [x for x in e.lines if x.rule.kind == "sightline"]
            after = judge(glassy.sample.task, e.candidate).after
            assert after is not None
            end = max(float(c.leave) for _, c in x.exact.clear)
            start, stop = eye(x.a), eye(x.b)
            at = tuple(round(s + (t - s) * (end + 1) / 2, 3) for s, t in zip(start, stop, strict=True))
            post = replace(thing("post", 0.0, size=(0.05, 0.05, 0.05)), position=(at[0], at[1], at[2]))
            worse = replace(after, objects=(*after.objects, post))
            (told,) = glass.look(program, worse, [(x.a, x.b)])
            assert told.verdict == "occluded" and told.met[-1]["id"] == "post"


def test_the_first_rooms_give_their_part_of_the_ledger(program: glass.Program) -> None:
    found = [e for d in DOMAINS for c in cases(d, 0) for e in glass.edits(program, c)]
    split = {e["id"]: e["split"] for e in MANIFEST["entries"]}
    part: Any = glass.ledger(found, MANIFEST["sha256"], split)
    own = {e.case.sample.id for e in found}
    assert part["entries"] == [e for e in LEDGER["entries"] if e["sample"] in own]
    assert Counter(e["of"] for e in part["entries"])["glass-twin"] == 6


def test_another_program_or_answer_is_refused(program: glass.Program, tmp_path: Path) -> None:
    (tmp_path / "x").write_bytes(b"x")
    with pytest.raises(Refusal, match="not the program"):
        glass.Program(tmp_path / "x", "0" * 64)
    s = scene()
    with pytest.raises(Refusal, match="NOT_FOUND"):
        glass.look(program, s, [(s.objects[0], thing("nobody", 1.0))])
    # A hidden rule wants the opposite, and unknown is neither.
    hidden = Constraint("hidden", ("a", "b"))
    assert [glass._line(hidden, v) for v in ("visible", "occluded", "unknown")] == ["refused", "allowed", "unknown"]
