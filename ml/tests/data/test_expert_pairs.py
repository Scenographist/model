"""Expert edits from the intake to lists for a ranker. Every edit, judgment and right here is made up."""

import contextlib
import copy
import json
import shutil
from collections.abc import Callable, Iterator
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
import torch

from scenographist_ml.canonical import canonical, digest_of, sha256_hex
from scenographist_ml.data import expert_fixture, expert_pairs
from scenographist_ml.data.candidates import make
from scenographist_ml.data.expert_fixture import CASES, MadeUpRights, write
from scenographist_ml.data.expert_pairs import (
    MAX_SOURCES,
    NEGATIVES,
    Intake,
    NoRights,
    eligible,
    export,
    gather,
    judged,
    read_edit,
    read_intake,
    read_lists,
    read_manifest,
    together,
    withdraw,
)
from scenographist_ml.data.scene import Constraint, Op, apply_ops, read_op, read_scene
from scenographist_ml.data.schema import judge
from scenographist_ml.errors import Refusal
from scenographist_ml.ranker.batch import NOBODY_SAID, by_people
from scenographist_ml.ranker.checkpoint import state_digest
from scenographist_ml.ranker.config import Recipe
from scenographist_ml.ranker.loop import backward
from scenographist_ml.ranker.model import build
from scenographist_ml.ranker.spool import Spool
from scenographist_ml.ranker.train import _loss

CONTRACT = Path(__file__).resolve().parents[3] / "contracts/ml/expert-pairs"
#: Source to: pairs that somebody decided, generated pairs, edits nobody spoke about, whether the accepted edit was shown.
#: Worked out by hand from `expert_fixture.CASES`: one accepted over each edit that was rejected by name and is allowed.
WANT = {
    "chosen": (1, 4, 8, True), "tie": (2, 8, 7, True), "outside": (1, 4, 7, False), "all-rejected-but-own": (4, 4, 0, False),
    "compound": (2, 0, 7, False), "cue": (2, 4, 5, True),
}  # fmt: skip
REFUSED = {
    "unknown": "nobody-said", "all-rejected": "all-rejected", "evaluation-only": "no-training-right", "sealed": "sealed",
    "beside-sealed": "related-to-held-out", "stale": "STALE_REVISION", "more-changed": "REPLAY_UNTOUCHED_CHANGED",
    "another-result": "REPLAY_MISMATCH", "not-permitted": "not-permitted", "breaks-a-rule": "ACCEPTED_BREAKS_A_RULE",
}  # fmt: skip


def refused(code: str) -> Any:
    return pytest.raises(Refusal, match=f"^{code}:")


@pytest.fixture(scope="module")
def made(tmp_path_factory: pytest.TempPathFactory) -> tuple[Path, Intake, MadeUpRights]:
    folder = tmp_path_factory.mktemp("expert") / "in"
    return folder, *write(folder)


type Made = tuple[Path, Intake, MadeUpRights]


def fresh(rights: MadeUpRights) -> MadeUpRights:
    return MadeUpRights(dict(rights.clear))


def record(made: Made, name: str) -> dict[str, Any]:
    out: dict[str, Any] = json.loads((made[0] / f"{name}.json").read_text())
    return out


def source(made: Made, name: str) -> Any:
    return next(s for s in made[1].sources if s.id == name)


def test_every_case_gives_the_pairs_that_were_worked_out(made: Made) -> None:
    folder, intake, rights = made
    found = gather(folder, intake, fresh(rights))
    assert {one.source.id: (len(one.said), len(one.generated), len(one.unsaid), one.inside) for _, one in found.lists} == WANT
    assert found.refused == REFUSED and set(WANT) | set(REFUSED) == set(CASES)
    for _, one in found.lists:
        ids = {c.id for c in one.task.candidates}
        better, worse = {a for a, _ in one.said}, {b for _, b in one.said}
        assert better | worse <= ids and not better & worse
        # What nobody spoke about is in no pair at all, and what was generated is not among what was said.
        assert not {*one.unsaid} & (better | worse | {b for _, b in one.generated})
        assert not worse & {b for _, b in one.generated}
        assert all(judge(one.task, c).feasible for c in one.task.candidates if c.id in better | worse)


def test_a_tie_has_no_order_and_neither_have_two_rejections(made: Made) -> None:
    _, one = next(x for x in gather(made[0], made[1], fresh(made[2])).lists if x[1].source.id == "tie")
    chosen = {a for a, _ in one.said}
    assert len(chosen) == 2 and not any({a, b} == chosen for a, b in (*one.said, *one.generated))
    everything = judged(read_edit(record(made, "all-rejected"), source(made, "all-rejected")), source(made, "all-rejected"))
    assert everything.said == everything.generated == ()


def test_the_same_bytes_each_time_and_as_committed(made: Made, tmp_path: Path) -> None:
    folder, intake, rights = made
    a, b = (export(folder, tmp_path / n, intake, fresh(rights)) for n in ("a", "b"))
    assert a == b
    files = sorted(p.relative_to(tmp_path / "a") for p in (tmp_path / "a").rglob("*") if p.is_file())
    assert files and all((tmp_path / "a" / f).read_bytes() == (tmp_path / "b" / f).read_bytes() for f in files)
    assert not [p for p in tmp_path.iterdir() if p.name.startswith(".")]
    for name, value in (("intake", json.loads((folder / "intake.json").read_text())), ("manifest", a[0]), ("receipt", a[1])):
        assert json.loads((CONTRACT / f"{name}.v1.json").read_text()) == value, name
    # A receipt can be shown to anybody: counts and fixed words, no name.
    text = canonical(a[1])
    assert not any(f'"{n}"' in text for n in CASES if n not in REFUSED.values()) and "made-up-studio" not in text
    with refused("DATASET_EXISTS"):
        export(folder, tmp_path / "a", intake, fresh(rights))


def test_nothing_is_opened_without_a_right(made: Made, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    folder, intake, rights = made
    opened: list[str] = []
    real = expert_pairs._bytes

    def noted(where: Path, s: Any) -> bytes:
        opened.append(s.id)
        return real(where, s)

    monkeypatch.setattr(expert_pairs, "_bytes", noted)
    with refused("NOTHING_TO_LEARN"):
        export(folder, tmp_path / "out", intake, NoRights())
    assert not opened and not (tmp_path / "out").exists()
    asked = fresh(rights)
    gather(folder, intake, asked)
    closed = {"evaluation-only", "sealed", "beside-sealed"}
    # Those are not even asked for, and the one without a permission is not opened.
    assert not closed & {*asked.asked} and not (closed | {"not-permitted"}) & {*opened} and len(opened) == 12


def test_a_right_that_goes_during_the_work_ends_it(made: Made, tmp_path: Path) -> None:
    folder, intake, rights = made

    class Going(MadeUpRights):
        def __init__(self, after: int) -> None:
            super().__init__(dict(rights.clear))
            self.after = after

        def reference(self, source: str, sha256: str, purpose: str) -> str | None:
            if len(self.asked) == self.after:
                self.withdraw("chosen")
            return super().reference(source, sha256, purpose)

    # Before its own turn, after it was read, and while the end is being checked.
    for n, after in enumerate((1, 9, 14)):
        with refused("RIGHTS_WITHDRAWN"):
            export(folder, tmp_path / str(n), intake, Going(after))
    assert not list(tmp_path.iterdir())


def change(made: Made, name: str, work: Callable[[dict[str, Any]], Any]) -> str:
    """The refusal of a source whose record was changed and cleared as it is now."""
    v = record(made, name)
    work(v)
    with pytest.raises(Refusal) as caught:
        judged(read_edit(v, source(made, name)), source(made, name))
    return caught.value.code


def test_damaged_and_contradicting_records(made: Made) -> None:
    def swapped(v: dict[str, Any]) -> None:
        v["accepted"], v["rejected"] = [{k: c[k] for k in ("ops", "cues")} for c in v["shown"] if c["id"] == v["rejected"][0]], []

    def both(v: dict[str, Any]) -> None:
        accepted = make([read_op(o) for o in v["accepted"][0]["ops"]], v["accepted"][0]["cues"]).id
        v["rejected"] = [accepted]

    # The labels swapped: the rejected edit does not lead to the approved state.
    assert change(made, "chosen", swapped) in ("REPLAY_MISMATCH", "REPLAY_UNTOUCHED_CHANGED")
    assert change(made, "chosen", both) == "EDIT_REFUSED"
    assert change(made, "chosen", lambda v: v.update(baseRevision=v["baseRevision"] + 1)) == "STALE_REVISION"
    assert change(made, "chosen", lambda v: v["after"].update(revision=v["before"]["revision"])) == "STALE_REVISION"
    assert change(made, "chosen", lambda v: v["before"]["objects"][0].update(name="another")) == "STALE_REVISION"
    assert change(made, "chosen", lambda v: v.update(rejected=["cand-0000000000000000"])) == "EDIT_REFUSED"
    assert change(made, "chosen", lambda v: v.update(outcome="tie")) == "EDIT_REFUSED"
    assert change(made, "chosen", lambda v: v.update(outcome="best")) == "EDIT_REFUSED"
    assert change(made, "all-rejected", lambda v: v["rejected"].pop()) == "EDIT_REFUSED"
    assert change(made, "tie", lambda v: v.update(accepted=[v["accepted"][0]] * 2)) == "EDIT_REFUSED"
    assert change(made, "tie", lambda v: v["shown"].append(v["shown"][0])) == "EDIT_REFUSED"
    assert change(made, "cue", lambda v: v["afterCues"].update({next(iter(v["afterCues"])): 1})) == "REPLAY_MISMATCH"
    assert change(made, "chosen", lambda v: v.update(note="call me")) == "SAMPLE_REFUSED"
    assert change(made, "chosen", lambda v: v.update(schema="scenographist-model.review-answer/v1")) == "EDIT_REFUSED"


def test_one_state_written_in_two_ways_is_one_edit(made: Made) -> None:
    """Accepted under one name and rejected under another, it would teach that an edit is better than itself."""

    def other_way(v: dict[str, Any]) -> tuple[str, str]:
        ops = [read_op(o) for o in v["accepted"][0]["ops"]]
        still = next(o for o in read_scene(v["before"]).objects if not o.locked and o.id not in {p.target for p in ops})
        # It also puts something where it is already.
        same = make([*ops, Op("move", still.id, still.position)], v["accepted"][0]["cues"])
        v["shown"].append(same.to_json())
        return make(ops, v["accepted"][0]["cues"]).id, same.id

    def reject(which: int) -> Callable[[dict[str, Any]], None]:
        return lambda v: v.update(rejected=[other_way(v)[which]])

    assert change(made, "chosen", reject(0)) == change(made, "chosen", reject(1)) == "EDIT_REFUSED"

    def tie_with_itself(v: dict[str, Any]) -> None:
        other_way(v)
        same = v["shown"].pop()
        v["shown"] = [c for c in v["shown"] if c["ops"] != v["accepted"][0]["ops"]]
        v.update(outcome="tie", rejected=[], accepted=[v["accepted"][0], {k: same[k] for k in ("ops", "cues")}])

    assert change(made, "chosen", tie_with_itself) == "EDIT_REFUSED"
    # Nobody spoke about the second way, so it is in no pair and the first one keeps its name.
    v = record(made, "chosen")
    own, same = other_way(v)
    one = judged(read_edit(v, source(made, "chosen")), source(made, "chosen"))
    assert {a for a, _ in one.said} == {own} and same in one.unsaid


def spots(v: Any, at: tuple[Any, ...] = ()) -> Iterator[tuple[Any, ...]]:
    """The way to everything in a record, with the first two of each list."""
    yield at
    for k in v if isinstance(v, dict) else range(min(len(v), 2)) if isinstance(v, list) else ():
        yield from spots(v[k], (*at, k))


@pytest.mark.parametrize("name", ["tie", "cue"])
def test_a_wrong_value_anywhere_is_a_refusal_and_no_crash(made: Made, name: str) -> None:
    v, own = record(made, name), source(made, name)
    ways = list(spots(v))
    assert len(ways) > 100
    broken: tuple[Any, ...] = ({}, [{}], [[]], None, True, -1, "x")
    for way in ways:
        for wrong in broken:
            changed: Any = copy.deepcopy(v) if way else wrong
            at = changed
            for k in way[:-1]:
                at = at[k]
            if way:
                at[way[-1]] = wrong
            with contextlib.suppress(Refusal):
                judged(read_edit(changed, own), own, negatives=False)


def rewritten(made: Made, folder: Path, name: str, work: Callable[[dict[str, Any]], Any]) -> tuple[Intake, MadeUpRights]:
    """The set with one other record that was cleared as it is now."""
    shutil.copytree(made[0], folder)
    v = json.loads((folder / f"{name}.json").read_text())
    work(v)
    raw = canonical(v).encode()
    (folder / f"{name}.json").write_bytes(raw)

    def cleared(intake: dict[str, Any]) -> None:
        next(s for s in intake["sources"] if s["id"] == name).update(sha256=sha256_hex(raw), bytes=len(raw))

    return intake_of(made, cleared), MadeUpRights({**made[2].clear, name: sha256_hex(raw)})


def test_one_malformed_record_is_counted_and_the_others_go_on(made: Made, tmp_path: Path) -> None:
    intake, rights = rewritten(made, tmp_path / "in", "chosen", lambda v: v.update(rejected=[{}]))
    found = gather(tmp_path / "in", intake, rights)
    assert found.refused == {**REFUSED, "chosen": "EDIT_REFUSED"} and len(found.lists) == len(WANT) - 1


def test_twins_of_an_accepted_edit(made: Made) -> None:
    """Two shown edits that leave the same scene are one edit, in whichever order they were shown."""
    v = record(made, "chosen")
    one = v["accepted"][0]
    still = {o["id"]: o["notes"] for o in v["before"]["objects"]}[one["ops"][0]["id"]]
    twin = make([*(read_op(o) for o in one["ops"]), Op("set notes", one["ops"][0]["id"], still)], one["cues"])
    own = source(made, "chosen")
    others = v["shown"]
    for shown in ([*others, twin.to_json()], [twin.to_json(), *others]):
        found = judged(read_edit({**v, "shown": shown}, own), own)
        assert found.said == judged(read_edit(v, own), own).said and twin.id in found.unsaid
        # Accepted and rejected at once is no preference.
        with refused("EDIT_REFUSED"):
            judged(read_edit({**v, "shown": shown, "rejected": [*v["rejected"], twin.id]}, own), own)


def test_an_edit_with_two_values_for_one_thing_is_in_no_pair(made: Made) -> None:
    v = record(made, "tie")
    target = v["accepted"][1]["ops"][0]["id"]
    two = [{"type": "set notes", "id": target, "notes": n} for n in ("left", "right")]
    assert change(made, "tie", lambda w: w["accepted"][1]["ops"].extend(two)) == "REPLAY_CONFLICT"
    clash = make([read_op(o) for o in two])
    own = source(made, "tie")
    found = judged(read_edit({**v, "shown": [*v["shown"], clash.to_json()], "rejected": [*v["rejected"], clash.id]}, own), own)
    assert found.said == judged(read_edit(v, own), own).said and not {clash.id} & {i for p in found.said for i in p}


def test_an_answer_of_a_blind_review_is_no_edit(made: Made) -> None:
    """Consent to a review covers evaluation. Its answers have another shape, so they can't come in by mistake."""
    answer = {"schema": "scenographist-model.review-answer/v1", "packetSha256": "a" * 64, "item": "x", "reviewer": "reviewer-ab", "outcome": "chosen"}
    with refused("SAMPLE_REFUSED"):
        read_edit(answer, source(made, "chosen"))


def test_an_edit_written_in_another_way_is_still_the_one_that_was_shown(made: Made) -> None:
    v = record(made, "chosen")
    one = v["accepted"][0]
    first = one["ops"][0]
    # The same object is moved there twice: another list of operations, one result.
    by = {o["id"]: o for o in v["before"]["objects"]}
    note = {"type": "set notes", "id": first["id"], "notes": by[first["id"]]["notes"]}
    one["ops"] = [*one["ops"], note]
    found = judged(read_edit(v, source(made, "chosen")), source(made, "chosen"))
    assert found.inside and len(found.said) == 1
    nothing = record(made, "outside")
    nothing["accepted"], nothing["after"] = [{"ops": [], "cues": {}}], {**nothing["before"], "revision": nothing["before"]["revision"] + 1}
    s = source(made, "outside")
    after = read_scene(nothing["after"]).digest()
    with refused("EDIT_EMPTY"):
        judged(read_edit(nothing, replace(s, after=after)), replace(s, after=after))


def test_generated_alternatives_are_controls_and_kept_apart(made: Made, tmp_path: Path) -> None:
    folder, intake, rights = made
    _, receipt = export(folder, tmp_path / "with", intake, fresh(rights))
    manifest, without = export(folder, tmp_path / "without", intake, fresh(rights), negatives=False)
    assert receipt["totals"]["pairsSaid"] == without["totals"]["pairsSaid"] == 12  # type: ignore[index, call-overload]
    assert receipt["totals"]["pairsGenerated"] == 24 and without["totals"]["pairsGenerated"] == 0  # type: ignore[index, call-overload]
    lists = [one for split in ("train", "validation") for one in read_lists(tmp_path / "without", split, str(manifest["sha256"]), fresh(rights))]
    assert len(lists) == 6 and not any(one.generated for one in lists) and NEGATIVES == 4


def intake_of(made: Made, work: Callable[[dict[str, Any]], Any]) -> Intake:
    v = json.loads((made[0] / "intake.json").read_text())
    work(v)
    raw = canonical(v).encode()
    return read_intake(raw, sha256_hex(raw))


def test_an_intake_is_what_the_owner_approved(made: Made) -> None:
    raw = (made[0] / "intake.json").read_bytes()
    with refused("INTAKE_REFUSED"):
        read_intake(raw + b" ", sha256_hex(raw))
    for work, code in (
        (lambda v: v["sources"].append(v["sources"][0]), "DUPLICATE_SOURCE"),
        (lambda v: v["sources"].append({**v["sources"][0], "id": "again"}), "DUPLICATE_SOURCE"),
        (lambda v: v["sources"][0].update(id="../secret"), "INTAKE_REFUSED"),
        (lambda v: v["sources"][0].update(holder="Jane Doe, Main Street 1"), "INTAKE_REFUSED"),
        (lambda v: v["sources"][0].update(purposes=["anything"]), "INTAKE_REFUSED"),
        (lambda v: v["sources"][0].update(sealed=1), "INTAKE_REFUSED"),
        (lambda v: v["sources"][0].pop("consentSha256"), "SAMPLE_REFUSED"),
        (lambda v: v.update(sources=[]), "INTAKE_REFUSED"),
    ):
        with refused(code):
            intake_of(made, work)
    assert MAX_SOURCES == 5000


def test_what_belongs_together_goes_to_one_side(made: Made, tmp_path: Path) -> None:
    folder, _, rights = made

    def chain(v: dict[str, Any]) -> None:
        by = {s["id"]: s for s in v["sources"]}
        by["chosen"]["assets"] = ["a1"]
        by["cue"]["assets"] = ["a1", "a2"]
        by["outside"]["assets"] = ["a2"]
        by["tie"]["world"] = by["outside"]["world"]

    linked = intake_of(made, chain)
    groups = together(linked.sources)
    assert {groups[i] for i in ("chosen", "cue", "outside", "tie")} == {"chosen"}
    assert together(tuple(reversed(linked.sources))) == groups
    manifest, _ = export(folder, tmp_path / "out", linked, fresh(rights))
    where: dict[str, set[str]] = {}
    shards: Any = manifest["shards"]
    for shard in shards:
        for own in shard["lists"]:
            where.setdefault(own["group"], set()).add(shard["split"])
    assert all(len(splits) == 1 for splits in where.values())

    def sealed(v: dict[str, Any]) -> None:
        chain(v)
        next(s for s in v["sources"] if s["id"] == "tie")["sealed"] = True

    # One sealed case at the end of the chain closes all of it.
    found = gather(folder, intake_of(made, sealed), fresh(rights))
    assert {i for i, why in found.refused.items() if why == "related-to-held-out"} == {"beside-sealed", "chosen", "cue", "outside"}


def test_rooms_that_nobody_called_related_but_are_copies(made: Made, tmp_path: Path) -> None:
    """The same edit under another name, with every declared link removed and one thing a hand further."""
    folder = tmp_path / "in"
    folder.mkdir()
    v = record(made, "chosen")
    (folder / "chosen.json").write_bytes((made[0] / "chosen.json").read_bytes())
    twin = copy.deepcopy(v)
    twin["source"] = "twin"
    moved = {op["id"] for op in twin["accepted"][0]["ops"]}
    for scene in (twin["before"], twin["after"]):
        scene["id"] = "another-scene"
        next(o for o in scene["objects"] if o["id"] not in moved)["position"]["x"] += 0.01
    before, after = (read_scene(twin[k]) for k in ("before", "after"))
    twin["beforeSha256"] = before.digest()
    raw = canonical(twin).encode()
    (folder / "twin.json").write_bytes(raw)
    s = source(made, "chosen")
    other = replace(s, id="twin", sha256=sha256_hex(raw), size=len(raw), family="f-x", world="w-x", before=before.digest(), after=after.digest())
    both = Intake((s, other), made[1].seed, True, "0" * 64)
    assert len(set(together(both.sources).values())) == 2
    found = gather(folder, both, MadeUpRights({x.id: x.sha256 for x in both.sources}))
    assert found.refused == {} and {g for g, _ in found.lists} == {"chosen"}

    # Near-copy lineage must still join a cleared source that yields no list.
    twin.update(outcome="unknown", accepted=[], rejected=[])
    raw = canonical(twin).encode()
    (folder / "twin.json").write_bytes(raw)
    other = replace(other, sha256=sha256_hex(raw), size=len(raw))
    both = replace(both, sources=(s, other))
    rights = MadeUpRights({x.id: x.sha256 for x in both.sources})
    found = gather(folder, both, rights)
    assert found.refused == {"twin": "nobody-said"}
    assert found.groups == {"chosen": "chosen", "twin": "chosen"}
    out = tmp_path / "out"
    manifest, _ = export(folder, out, both, rights)
    rights.withdraw("twin")
    assert eligible(out, str(manifest["sha256"]), rights)


def test_bytes_that_changed_after_they_were_cleared(made: Made, tmp_path: Path) -> None:
    folder = tmp_path / "in"
    intake, rights = write(folder, ("chosen", "tie", "cue"))
    raw = (folder / "tie.json").read_bytes()
    (folder / "tie.json").write_bytes(raw.replace(b"tie", b"tiE", 1))
    (folder / "cue.json").unlink()
    found = gather(folder, intake, rights)
    assert found.refused == {"tie": "SOURCE_CHANGED", "cue": "SOURCE_MISSING"} and len(found.lists) == 1
    (folder / "tie.json").unlink()
    (folder / "tie.json").symlink_to(made[0] / "tie.json")
    with pytest.raises(OSError, match="symbolic"):
        gather(folder, intake, rights)


def test_a_withdrawal_takes_the_shard_and_all_that_names_the_old_set(made: Made, tmp_path: Path) -> None:
    folder, intake, given = made
    rights, root = fresh(given), tmp_path / "out"
    manifest, _ = export(folder, root, intake, rights)
    old = str(manifest["sha256"])
    assert eligible(root, old, rights) == []
    shards: Any = manifest["shards"]
    lost = next(s for s in shards if any(o["source"] == "tie" for o in s["lists"]))
    rights.withdraw("tie")
    # Already before anybody removes anything the shard is not opened.
    with refused("RIGHTS_WITHDRAWN"):
        list(read_lists(root, lost["split"], old, rights))
    assert eligible(root, old, rights) == ["1 of 6 sources may not be used any more"]
    # And in the middle of a shard, for each list that did not come yet.
    late = fresh(given)
    big = max(shards, key=lambda s: len(s["lists"]))
    lists = read_lists(root, big["split"], old, late)
    next(lists)
    assert len(big["lists"]) > 1
    late.withdraw(big["lists"][1]["source"])
    with refused("RIGHTS_WITHDRAWN"):
        next(lists)
    done = withdraw(root, ["tie"])
    assert done["shardsRemoved"] == [lost["sha256"]] and done["listsRemoved"] == len(lost["lists"]) and done["replaces"] == old
    assert not (root / "shards" / f"{lost['sha256']}.jsonl").exists()
    after = read_manifest(root)
    assert "tie" not in canonical(after) and after["replaces"] == old and eligible(root, old, rights) == ["the set was changed by a withdrawal"]
    assert eligible(root, after["sha256"], rights) == []
    with refused("DATASET_CHANGED"):
        next(read_lists(root, "train", old, rights))
    left = [one for split in ("train", "validation") for one in read_lists(root, split, after["sha256"], rights)]
    assert len(left) == 6 - len(lost["lists"])
    # The others come back with a new export.
    again, _ = export(folder, tmp_path / "again", intake, rights)
    rest: Any = again["shards"]
    assert sum(len(s["lists"]) for s in rest) == 5
    assert eligible(tmp_path / "gone", old, rights) == ["the set is not there any more"]


def test_a_changed_shard_or_manifest_is_not_read(made: Made, tmp_path: Path) -> None:
    folder, intake, rights = made
    manifest, _ = export(folder, tmp_path / "out", intake, fresh(rights))
    shards: Any = manifest["shards"]
    where = tmp_path / "out" / "shards" / f"{shards[0]['sha256']}.jsonl"
    where.write_bytes(where.read_bytes().replace(b'"said":[[', b'"said":[ [', 1))
    with refused("DATASET_CHANGED"):
        list(read_lists(tmp_path / "out", shards[0]["split"], str(manifest["sha256"]), fresh(rights)))
    changed = json.loads((tmp_path / "out" / "manifest.json").read_text())
    changed["shards"][0]["split"] = "test"
    (tmp_path / "out" / "manifest.json").write_text(json.dumps(changed))
    with refused("MANIFEST_REFUSED"):
        read_manifest(tmp_path / "out")
    with refused("PURPOSE_REFUSED"):
        next(read_lists(tmp_path / "out", "test", "0" * 64, rights))


def test_the_lists_go_through_the_ranker_without_changing_a_weight(made: Made, tmp_path: Path) -> None:
    """Forward, loss and backward on made-up judgments. There is no optimizer, so nothing is learned."""
    folder, intake, rights = made
    manifest, _ = export(folder, tmp_path / "out", intake, fresh(rights))
    lists = [one for split in ("train", "validation") for one in read_lists(tmp_path / "out", split, str(manifest["sha256"]), fresh(rights))]
    recipe = Recipe("compact-set/1", "pairwise-logistic", 0.01, 0.0, 1.0, 1, 8, 0, 1, 0.0, 10, 60, 7)
    model = build(recipe.architecture, 7)
    before = state_digest(model.state_dict())
    batch = by_people(lists)
    for row, one in enumerate(lists):
        want, places = one.grades(), {c.id: i for i, c in enumerate(one.task.candidates)}
        assert {i for i, p in places.items() if int(batch.grades[row, p]) != NOBODY_SAID and bool(batch.mask[row, p])} == set(want)
        # A name of a source is nowhere in what a ranker is given.
        assert not any(name in one.id for name in CASES)
    loss = _loss(model, batch, recipe)
    assert 0 < backward(model, loss, recipe.clip) < 1e3
    # By hand: the mean over the pairs that somebody decided, then over the lists.
    scores = model(batch)
    each = [
        torch.stack([torch.nn.functional.softplus(scores[r, p[b]] - scores[r, p[a]]) for a, b in one.said]).mean()
        for r, one in enumerate(lists)
        for p in [{c.id: i for i, c in enumerate(one.task.candidates)}]
    ]
    assert float(loss.detach()) == pytest.approx(float(torch.stack(each).mean().detach()), rel=1e-6)
    # The scores of what nobody judged can be anything.
    silent = batch.mask & (batch.grades == NOBODY_SAID)
    assert silent.any()
    (slope,) = torch.autograd.grad(_loss_of(scores, batch), scores)
    assert not slope[silent].any()
    with Spool(lambda: None) as spool:
        for one in lists:
            spool.add(by_people([one]))
        assert torch.equal(spool.read(range(len(lists))).grades, batch.grades)
    more = by_people(lists, generated=True)
    assert int((more.grades == 0).sum()) > int((batch.grades == 0).sum())
    assert state_digest(model.state_dict()) == before


def _loss_of(scores: Any, batch: Any) -> Any:
    from scenographist_ml.ranker.loss import pairwise_logistic  # noqa: PLC0415

    return pairwise_logistic(scores, batch.grades, batch.mask & (batch.grades > NOBODY_SAID))


def test_the_fixture_says_that_it_is_made_up(made: Made) -> None:
    assert made[1].synthetic is True and expert_fixture.SEED == made[1].seed
    moved = record(made, "outside")["accepted"][0]["ops"][0]
    assert isinstance(read_op(moved), Op)


def test_group_withdrawal_spans_shards_and_survives_reexport(made: Made, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    folder, _, given = made
    monkeypatch.setattr(expert_pairs, "SHARD_LISTS", 1)

    def lineage(v: dict[str, Any]) -> None:
        by = {s["id"]: s for s in v["sources"]}
        by["chosen"]["assets"] = by["tie"]["assets"] = by["unknown"]["assets"] = ["origin-asset"]

    intake = intake_of(made, lineage)
    rights = fresh(given)
    out = tmp_path / "out"
    manifest, _ = export(folder, out, intake, rights)
    shards: Any = manifest["shards"]
    group = [s for s in shards if s["lists"][0]["source"] in ("chosen", "tie")]
    assert len(group) == 2 and group[0]["split"] == group[1]["split"]
    first, later = group
    rows = read_lists(out, first["split"], str(manifest["sha256"]), rights)
    # Revoking the later source must block the earlier related list too.
    rights.withdraw(later["lists"][0]["source"])
    delivered: list[str] = []
    with refused("RIGHTS_WITHDRAWN"):
        for row in rows:
            delivered.append(row.id)
    assert {s["lists"][0]["list"] for s in group}.isdisjoint(delivered)
    # An unjudged source also names the group, even though no shard contains its bytes.
    summary = withdraw(out, ["unknown"])
    assert set(summary["shardsRemoved"]) == {s["sha256"] for s in group}  # type: ignore[arg-type]
    emit, receipt = export(folder, tmp_path / "again", intake, rights)
    assert receipt["refused"]["related-to-withdrawn"] == 2  # type: ignore[index, call-overload]
    emitted: Any = emit["shards"]
    assert sum(len(s["lists"]) for s in emitted) == 4


def test_author_lineage_joins_before_rights_or_scene_reads(made: Made, monkeypatch: pytest.MonkeyPatch) -> None:
    folder, _, given = made

    def lineage(v: dict[str, Any]) -> None:
        by = {s["id"]: s for s in v["sources"]}
        by["chosen"]["contributor"] = by["cue"]["contributor"] = by["evaluation-only"]["contributor"] = "author-a"

    linked = intake_of(made, lineage)
    groups = together(linked.sources)
    assert groups["chosen"] == groups["cue"] == groups["evaluation-only"]
    actual = expert_pairs._bytes

    def observed(path: Path, s: expert_pairs.Source) -> bytes:
        assert s.id not in {"chosen", "cue", "evaluation-only"}
        return actual(path, s)

    monkeypatch.setattr(expert_pairs, "_bytes", observed)
    found = gather(folder, linked, fresh(given))
    assert found.refused["chosen"] == found.refused["cue"] == "related-to-held-out"


def test_real_manifest_cannot_omit_contributor_lineage(made: Made) -> None:
    with refused("INTAKE_REFUSED"):
        intake_of(made, lambda v: v.update(synthetic=False))


def test_an_open_reader_stops_when_its_manifest_is_replaced(made: Made, tmp_path: Path) -> None:
    folder, intake, given = made
    rights = fresh(given)
    out = tmp_path / "out"
    manifest, _ = export(folder, out, intake, rights)
    shards: Any = manifest["shards"]
    shard = max(shards, key=lambda s: len(s["lists"]))
    rows = read_lists(out, shard["split"], str(manifest["sha256"]), rights)
    assert next(rows).id == shard["lists"][0]["list"]
    withdraw(out, [shard["lists"][1]["source"]])
    with refused("DATASET_CHANGED"):
        next(rows)


def test_unjudged_lineage_revocation_blocks_reader_and_checkpoint(made: Made, tmp_path: Path) -> None:
    def linked(v: dict[str, Any]) -> None:
        by = {s["id"]: s for s in v["sources"]}
        by["chosen"]["assets"] = by["unknown"]["assets"] = ["shared-origin"]

    intake = intake_of(made, linked)
    rights = fresh(made[2])
    directory = tmp_path / "out"
    manifest, _ = export(made[0], directory, intake, rights)
    shards: Any = manifest["shards"]
    shard = next(s for s in shards if any(row["source"] == "chosen" for row in s["lists"]))
    digest = str(manifest["sha256"])
    assert eligible(directory, digest, rights) == []
    rights.withdraw("unknown")
    assert eligible(directory, digest, rights)
    with refused("RIGHTS_WITHDRAWN"):
        list(read_lists(directory, shard["split"], digest, rights))


@pytest.mark.parametrize("lineage", ["project", "nearCopyGroup"])
def test_known_lineage_links_distinct_worlds_before_scene_reads(made: Made, monkeypatch: pytest.MonkeyPatch, lineage: str) -> None:
    def link(v: dict[str, Any]) -> None:
        by = {s["id"]: s for s in v["sources"]}
        by["chosen"][lineage] = by["evaluation-only"][lineage] = "shared-origin"

    intake = intake_of(made, link)
    groups = together(intake.sources)
    assert groups["chosen"] == groups["evaluation-only"]
    opened: list[str] = []
    actual = expert_pairs._bytes

    def observe(folder: Path, s: expert_pairs.Source) -> bytes:
        opened.append(s.id)
        return actual(folder, s)

    monkeypatch.setattr(expert_pairs, "_bytes", observe)
    result = gather(made[0], intake, fresh(made[2]))
    assert result.refused["chosen"] == "related-to-held-out"
    assert not set(opened) & {"chosen", "evaluation-only"}


def test_published_labels_cannot_accept_and_reject_one_candidate(made: Made) -> None:
    s = source(made, "chosen")
    chosen = judged(read_edit(record(made, s.id), s), s)
    row: Any = expert_pairs._row(chosen)
    row["said"].append(list(reversed(row["said"][0])))
    with refused("SAMPLE_REFUSED"):
        expert_pairs._read_list(row)


def test_synthetic_designer_disagreement_stays_in_two_lists_on_one_side(made: Made, tmp_path: Path) -> None:
    base = record(made, "chosen")
    chosen = make(tuple(map(read_op, base["accepted"][0]["ops"])), base["accepted"][0]["cues"])
    other = next(row for row in base["shown"] if row["id"] == base["rejected"][0])
    before = read_scene(base["before"])
    alternate = make(tuple(map(read_op, other["ops"])), other["cues"])
    after = replace(apply_ops(before, alternate.ops), revision=before.revision + 1)
    rival = {
        **base,
        "source": "other-review",
        "accepted": [{"ops": other["ops"], "cues": other["cues"]}],
        "rejected": [chosen.id],
        "after": after.to_json(),
        "afterCues": {**base["timing"]["cues"], **other["cues"]},
    }
    incoming = tmp_path / "in"
    incoming.mkdir()
    original = replace(source(made, "chosen"), contributor="fixture-author-a")
    raw = canonical(rival).encode()
    opposed = replace(original, id="other-review", sha256=sha256_hex(raw), size=len(raw), after=after.digest(), contributor="fixture-author-b")
    (incoming / "chosen.json").write_bytes((made[0] / "chosen.json").read_bytes())
    (incoming / "other-review.json").write_bytes(raw)
    intake = replace(made[1], sources=(original, opposed))
    rights = MadeUpRights({s.id: s.sha256 for s in intake.sources})
    out = tmp_path / "out"
    manifest, receipt = export(incoming, out, intake, rights, negatives=False)
    shards: Any = manifest["shards"]
    assert len(shards) == 1
    rows = list(read_lists(out, shards[0]["split"], str(manifest["sha256"]), rights))
    assert {row.said for row in rows} == {((chosen.id, alternate.id),), ((alternate.id, chosen.id),)}
    assert receipt["synthetic"] is True


def test_a_real_intake_needs_project_even_with_contributor_lineage(made: Made) -> None:
    def identify(v: dict[str, Any]) -> None:
        v["synthetic"] = False
        for row in v["sources"]:
            row["contributor"] = "fixture-author"

    with refused("INTAKE_REFUSED"):
        intake_of(made, identify)


@pytest.mark.parametrize("linked", [False, True])
def test_legacy_manifest_can_read_only_a_fully_bound_group(made: Made, tmp_path: Path, linked: bool) -> None:
    def link(v: dict[str, Any]) -> None:
        by = {s["id"]: s for s in v["sources"]}
        by["chosen"]["project"] = by["unknown"]["project"] = "legacy-origin"

    intake = intake_of(made, link) if linked else made[1]
    out = tmp_path / "out"
    rights = fresh(made[2])
    manifest, _ = export(made[0], out, intake, rights)
    legacy = {key: value for key, value in manifest.items() if key not in {"groupPermissions", "sha256"}}
    digest = digest_of(legacy)
    (out / "manifest.json").write_text(canonical({**legacy, "sha256": digest}))
    shards: Any = manifest["shards"]
    shard = next(s for s in shards if any(row["source"] == "chosen" for row in s["lists"]))
    if linked:
        assert eligible(out, digest, rights) == ["the set lacks complete group permissions"]
        with refused("MANIFEST_REFUSED"):
            list(read_lists(out, shard["split"], digest, rights))
    else:
        assert eligible(out, digest, rights) == []
        assert list(read_lists(out, shard["split"], digest, rights))


def test_eligibility_detects_manifest_replacement_during_permission_check(made: Made, tmp_path: Path) -> None:
    out = tmp_path / "out"
    manifest, _ = export(made[0], out, made[1], fresh(made[2]))

    class Replaced(MadeUpRights):
        def reference(self, source: str, sha256: str, purpose: str) -> str | None:
            if not self.asked:
                withdraw(out, ["chosen"])
            return super().reference(source, sha256, purpose)

    assert eligible(out, str(manifest["sha256"]), Replaced(dict(made[2].clear))) == ["the set changed while checking group permissions"]


def test_generated_alternatives_do_not_rank_guessed_requirements(made: Made) -> None:
    s = source(made, "chosen")
    edit = read_edit(record(made, s.id), s)
    objects = edit.before.objects
    missing = tuple(Constraint("min-clearance", (obj.id, objects[(i + 1) % len(objects)].id), None) for i, obj in enumerate(objects))
    assert expert_pairs._generated(edit, set(), "control")
    assert expert_pairs._generated(replace(edit, task=replace(edit.task, constraints=missing)), set(), "control") == []


def test_reader_refuses_a_connected_group_in_two_splits(made: Made, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(expert_pairs, "SHARD_LISTS", 1)

    def lineage(v: dict[str, Any]) -> None:
        for row in v["sources"]:
            if row["id"] in {"chosen", "tie"}:
                row["project"] = "shared-project"

    directory = tmp_path / "out"
    rights = fresh(made[2])
    export(made[0], directory, intake_of(made, lineage), rights)
    manifest = json.loads((directory / "manifest.json").read_text())
    shard = next(s for s in manifest["shards"] if s["lists"][0]["source"] == "chosen")
    shard["split"] = "validation" if shard["split"] == "train" else "train"
    body = {key: value for key, value in manifest.items() if key != "sha256"}
    manifest["sha256"] = digest_of(body)
    (directory / "manifest.json").write_text(canonical(manifest))
    with pytest.raises(Refusal, match="MANIFEST_REFUSED: a source group crosses expert splits"):
        list(read_lists(directory, "train", manifest["sha256"], rights))
