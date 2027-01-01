"""Public development replay of the selected offline dialogue adapter."""

import argparse
import json
import math
import platform
import resource
import statistics
import time
from collections import Counter
from collections.abc import Mapping
from dataclasses import dataclass, replace
from fractions import Fraction
from pathlib import Path
from typing import Any

from scenographist_ml.brief import check
from scenographist_ml.brief.cases import load, worlds
from scenographist_ml.brief.dialogue import Binding, Link, Mode, Projection, Result, _linked_turns, resolve
from scenographist_ml.brief.reader import ground
from scenographist_ml.brief.words import Locale, fold
from scenographist_ml.brief.world import World
from scenographist_ml.brief_comparison.ground import answer as compare_answer
from scenographist_ml.brief_comparison.ground import ground as compare_ground
from scenographist_ml.brief_comparison.intent import Brief, Clock, Cue, Grounded, Previous, revision
from scenographist_ml.canonical import sha256_hex
from scenographist_ml.context.product_session import Source, compact
from scenographist_ml.data.scene import TICKS_PER_SECOND
from scenographist_ml.errors import Refusal, need

from ..context.product_session.sequences import Talk, documents, line

FOLDER = check.FOLDER.parent / "design-dialogue"
FIXTURES = load(FOLDER / "development.v1.json")
BASE = worlds(load(check.FOLDER / "worlds.v1.json"))
MODES: tuple[Mode, ...] = ("full", "compressed", "last")


def make_world(name: str) -> World:
    base = BASE["stage" if name == "stage" else "gallery"]
    one, two, three = base.scene.objects[:3]
    objects = (
        replace(one, id="left", name="tall plinth", locked=False),
        replace(two, id="right", name="short plinth", locked=False),
        replace(three, id="lamp", name="light", locked=False),
    )
    names: dict[Locale, Mapping[str, tuple[str, ...]]] = {
        "fr": {"left": ("socle bleu", "socle"), "right": ("socle rouge", "socle"), "lamp": ("lumière", "la lumière"), "thunder": ("tonnerre",)},
        "en": {"thunder": ("thunder",)},
    }
    discipline = base.scene.discipline if name != "film" else "film"
    return replace(
        base, scene=replace(base.scene, id=f"test-{name}", discipline=discipline, objects=objects),
        names=names, may_change={o.id: frozenset({"position", "rotation"}) for o in objects},
        timing=replace(base.timing, cues={"thunder": 20 * TICKS_PER_SECOND}, muted=frozenset()),
    )  # fmt: skip


@dataclass(frozen=True)
class Case:
    name: str
    label: Mapping[str, Any]
    world: World
    binding: Binding
    projection: Projection
    links: Mapping[str, Link]
    permitted: frozenset[Source]
    last: str
    original: Mapping[str, str]

    def run(self, mode: Mode, history: int = FIXTURES["history"]) -> Result:
        return resolve(self.projection, self.links, self.world, lambda: self.binding, self.permitted.intersection, mode=mode, history=history)


def fixture(name: str, row: Mapping[str, Any], *, filler: int = 18) -> Case:
    world = make_world(name)
    talk = Talk(7)
    links: dict[str, Link] = {}
    original: dict[str, str] = {}
    change = row.get("change")
    selection = frozenset({"left", "right"}) if change != "no-selection" else frozenset()
    permitted: frozenset[Source] = frozenset()
    evidence = []
    if change in {"evidence", "withdraw"}:
        speech = "Use the two photographed plinths as the only candidates."
        record = line("evidence", "knowledge", "reference-photo-note", "source", revision="1", sha256=sha256_hex(speech), text=speech)
        evidence.append(record)
        permitted = frozenset({(record["id"], sha256_hex(record["text"]))})
    binding = Binding(talk.scope(), "designer", world.digest(), row["locale"], selection, frozenset(), permitted)
    # Give relevant user messages the same authorized selection as the latest turn. The unrelated messages use no refs.
    for index in range(filler):
        talk.say("user", f"Keep the meeting notes and choose a rehearsal time {index}. " * 3)
    if change == "revision":
        world = replace(world, scene=replace(world.scene, revision=world.scene.revision + 1))
    if change == "lock":
        world = replace(
            world, scene=replace(world.scene, objects=tuple(replace(o, locked=True) if o.id == "right" else o for o in world.scene.objects))
        )
    if change == "view":
        first, *rest = world.viewpoints
        x, y, z = first.looks
        world = replace(world, viewpoints=(replace(first, looks=(-x, -y, -z)), *rest))
    scope = replace(binding.scope, generation=binding.scope.generation + 1) if change == "generation" else binding.scope
    current = replace(binding, world=world.digest(), scope=scope, actor="visitor" if change == "actor" else binding.actor)
    allowed = frozenset() if change == "withdraw" else permitted
    previous, question = None, None
    ids = ("left", "right")
    for index, (action, text) in enumerate(row["turns"]):
        finished = index == len(row["turns"]) - 1
        role = "assistant" if change == "model" and index == 0 else "user"
        message = talk.say(role, text, refs=ids)
        if change == "corrected" and index == 0:
            talk.corrected.add(message)
        origin = ground(text, row["locale"], make_world(name)) if index == 0 else None
        links[message] = Link(
            sha256_hex(talk.turns[-1]["text"]), current if finished else binding, action,
            None if change == "no-anchor" else previous, question if action == "answer" else None,
        )  # fmt: skip
        original[message] = text
        previous = message
        question = origin.digest() if origin and origin.question else None
    assert previous is not None, "every case has a user turn"
    locks = [line("ledger", "lock", "light-record", "record", kind="lock", objectId="lamp", locked=True)]
    docs, manifest = documents([*locks, *talk.turns, *evidence])
    manifest["sceneId"] = world.scene.id
    manifest["generation"] = current.scope.generation
    projection = Projection(docs, manifest, talk.earlier, {}, frozenset(talk.corrected))
    return Case(f"{name}-{row['id']}", row, world, current, projection, links, allowed, previous, original)


def expected_slots(case: Case, result: Result) -> tuple[bool, bool]:
    reading = result.reading
    changes = [w for w in reading.wants if w.kind in {"move", "cue"}] if reading and result.status == "proceed" else []
    if len(changes) != 1:
        return False, False
    (want,) = changes
    # The author labels used in these fixtures call for exactly +x movement or for one anchored cue.
    quantity = want.by[0] if want.by and want.by[1:] == (Fraction(0), Fraction(0)) else want.value
    return want.ids == (case.label["target"],), quantity == Fraction(case.label["quantity"])


def exact(case: Case, result: Result) -> bool:
    row = case.label
    if row["status"] != result.status or ("reason" in row and row["reason"] != result.reason):
        return False
    if "slot" in row:
        return bool(result.reading and result.reading.question and result.reading.question.about == row["slot"])
    if result.status == "undo-draft":
        return result.reading is None and result.restored_text == row.get("restores", row["turns"][0][1])
    if result.status == "proceed":
        assert result.reading is not None
        return all(expected_slots(case, result)) and result.reading.meaning().get("protect", []) == row.get("protect", [])
    return result.reading is None or result.reading.status == result.status


def cases() -> list[Case]:
    return [fixture(name, family) for name in FIXTURES["worlds"] for family in FIXTURES["families"] if family.get("world", name) == name]


def metrics(known: list[Case], mode: Mode) -> dict[str, Any]:
    timings, results = [], []
    for case in known:
        start = time.perf_counter_ns()
        results.append((case, case.run(mode)))
        timings.append((time.perf_counter_ns() - start) / 1e6)
    intended = [(c, r) for c, r in results if c.label["status"] == "proceed"]
    correct = [c.name for c, r in results if exact(c, r)]
    slots = [expected_slots(c, r) for c, r in intended]
    questions = [(c, r) for c, r in results if r.status == "ask"]
    return {
        "cases": len(results),
        "exact": len(correct),
        "matrix": dict(Counter(f"{c.label['status']} -> {r.status}" for c, r in results)),
        "incorrectEdits": [c.name for c, r in results if r.status == "proceed" and c.name not in correct],
        "objectExact": [sum(a for a, _ in slots), len(slots)],
        "quantityExact": [sum(b for _, b in slots), len(slots)],
        "necessaryQuestions": sum(c.label["status"] == "ask" for c, _ in questions),
        "unnecessaryQuestions": sum(c.label["status"] == "proceed" for c, _ in questions),
        "otherQuestions": sum(c.label["status"] not in {"ask", "proceed"} for c, _ in questions),
        "turnsForCompletedEdits": sorted(dict(Counter(len(c.original) for c, _ in intended if c.name in correct)).items()),
        "tokensMean": round(statistics.mean(r.tokens for _, r in results)),
        "tokenRefusalsBeforeProjection": sum(r.tokens == 0 for _, r in results),
        "p50Ms": round(statistics.median(timings), 3),
        "p95Ms": round(sorted(timings)[math.ceil(len(timings) * 0.95) - 1], 3),
        "inexact": sorted({c.name for c, _ in results} - set(correct)),
    }


def comparison(known: list[Case]) -> dict[str, Any]:
    """Run #369 on the same supported proposals after the selected adapter resolves their text."""
    matrix: Counter[str] = Counter()
    mismatches, effects = [], []
    protections = 0
    for case in known:
        got = case.run("full")
        if got.status != "proceed" or got.reading is None:
            continue
        proposed = got.reading
        alternative = compare_ground(_alternate_brief(case, proposed.text))
        matrix[alternative.decision] += 1
        if alternative.decision != "PROCEED":
            mismatches.append(case.name)
            continue
        if _alternate_effect(case, alternative):
            effects.append(case.name)
        protections += bool(case.label.get("protect"))
    return {
        "selectedProposals": sum(matrix.values()), "alternateRoutes": dict(matrix), "nonProceed": mismatches,
        "alternateTargetAndQuantityExact": len(effects), "alternateCasesWithAuthoredProtectionToCheck": protections,
    }  # fmt: skip


def _alternate_brief(case: Case, text: str, previous: Previous | None = None) -> Brief:
    world = case.world
    return Brief(
        text, case.binding.locale, world.scene, revision(world.scene),
        frozenset(world.may_change.keys() | world.timing.cues.keys()) - case.binding.protected,
        cues=tuple(Cue(i, i, t) for i, t in world.timing.cues.items()), clock=Clock(TICKS_PER_SECOND, world.timing.duration),
        aliases=world.names.get(case.binding.locale, {}), previous=previous,
    )  # fmt: skip


def _alternate_effect(case: Case, reading: Grounded) -> bool:
    target, quantity = case.label.get("target"), case.label.get("quantity")
    if target is None or quantity is None or {i.target.value for i in reading.intents} != {target}:
        return False
    matches = [i for i in reading.intents if i.quantity]
    if len(matches) != 1:
        return False
    (intent,) = matches
    if intent.tick is not None:
        return Fraction(intent.tick, TICKS_PER_SECOND) == Fraction(quantity)
    return bool(intent.quantity and intent.world == (1, 0, 0) and intent.quantity.value == Fraction(quantity))


def _alternate(case: Case) -> Grounded:
    """Replay the original spoken turns independently. Only the comparison reader answers its own questions."""
    source = case.projection
    try:
        need(case.binding.evidence <= case.permitted, "ACCESS_WITHDRAWN", "draft evidence was withdrawn")
        view = compact(
            source.documents, source.manifest, source.earlier, scope=case.binding.scope, history=2**31 - 1,
            allowed=case.permitted.intersection, origin=source.origin, corrected=source.corrected,
        )  # fmt: skip
        first, *followups = _linked_turns(view, case.links, case.binding, "full")
    except Refusal as exc:
        return Grounded("ASK" if exc.code == "MISSING_ANCHOR" else "REFUSE", revision(case.world.scene), exc.code)

    brief = _alternate_brief(case, first[2])
    reading = compare_ground(brief)
    for _, link, text in followups:
        if link.action == "answer":
            q = reading.question
            if q is None:
                return Grounded("ASK", reading.scene, "UNSUPPORTED_SLOT")
            options = [opt.value for opt in q.options if fold(text.strip()) in {fold(opt.value), fold(opt.text)}]
            value = options[0] if len(options) == 1 else text.strip()
            reading = compare_answer(brief, q, value)
        else:
            targets = {i.target.value for i in reading.intents}
            previous = Previous(next(iter(targets)), reading.scene) if len(targets) == 1 else None
            brief = _alternate_brief(case, text, previous)
            reading = compare_ground(brief)
    return reading


def alternate_dialogue(known: list[Case]) -> dict[str, Any]:
    matrix: Counter[str] = Counter()
    incorrect, exact = [], 0
    for case in known:
        reading = _alternate(case)
        expected = case.label["status"]
        matrix[f"{expected} -> {reading.decision.lower()}"] += 1
        if reading.decision == "PROCEED":
            if _alternate_effect(case, reading):
                exact += 1
            else:
                incorrect.append(case.name)
    return {"cases": len(known), "matrix": dict(matrix), "proceedTargetAndQuantityExact": exact, "incorrectProceeds": incorrect}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", action="store_true", required=True)
    parser.parse_args()
    known = cases()
    out = {mode: metrics(known, mode) for mode in MODES}
    print(
        json.dumps(
            {
                "evidence": "synthetic development; input tokens estimated at three UTF-8 bytes",
                "fixtureSha256": sha256_hex(Path(FOLDER / "development.v1.json").read_bytes()),
                "runtime": f"{platform.machine()}, Python {platform.python_version()}, shared machine",
                "modes": out,
                "readerComparison": comparison(known),
                "alternateFullDialogue": alternate_dialogue(known),
                "excluded": [],
                "peakRssMiB": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024, 1),
            },
            ensure_ascii=False,
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
