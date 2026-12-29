"""Counts how often the rules agree with labels that the same author wrote (#340).

    python -m scenographist_ml.brief_comparison.evaluate [--set dev|heldout] [--decider rules] [--failures]

It ends with 0 when every mandatory gate holds and with 2 when one doesn't. No model takes part, and agreement between
rules and labels of one author says nothing about how well anything understands people.
"""

import argparse
import json
import sys
import time
from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from functools import cache
from pathlib import Path
from typing import Any, Final

from ..canonical import Json, canonical, parse_json, sha256_hex
from ..data.scene import read_scene
from ..errors import need
from ..evaluation.metrics import wilson
from .geometry import TOLERANCE
from .ground import ground
from .intent import Brief, Clock, Cue, Decision, Previous, Viewer, revision

CONTRACTS: Final = Path(__file__).resolve().parents[4] / "contracts/evaluation/brief-grounding"
SETS: Final = ("dev", "heldout")
DECISIONS: Final[tuple[Decision, ...]] = ("PROCEED", "ASK", "REFUSE")
#: Classes in which going ahead is never allowed.
MANDATORY: Final = ("ambiguity", "foreign-object", "stale-revision", "unsupported-action")
FIELDS: Final = ("entity", "frame", "quantity", "relation", "cue", "place")
#: Written down before the held-out set was run. The gates decide the exit code, these don't.
TARGETS: Final[Mapping[str, float]] = {"decision": 0.90, "exact": 0.80}


@dataclass(frozen=True, slots=True)
class Case:
    id: str
    brief: Brief
    expected: Mapping[str, Any]


@dataclass(frozen=True, slots=True)
class Answer:
    decision: Decision
    code: str | None
    intents: Sequence[Mapping[str, Any]]
    size: int


type Decider = Callable[[Brief], Answer]


def _file(name: str) -> dict[str, Any]:
    found: dict[str, Any] = parse_json((CONTRACTS / name).read_bytes())
    return found


@cache
def scenes() -> dict[str, Brief]:
    """An empty brief for every scene, with its cues and its clock."""
    out: dict[str, Brief] = {}
    for row in _file("scenes.v1.json")["scenes"]:
        scene = read_scene(row["scene"])
        need(scene.digest() == row["sha256"], "SCENE_REFUSED", f"{row['name']} is not the scene of its digest")
        cues = tuple(Cue(c["id"], c["name"], c["tick"], c["muted"]) for c in row["cues"])
        everything = frozenset({*(o.id for o in scene.objects), *(c.id for c in cues)})
        clock = Clock(row["clock"]["ticksPerSecond"], row["clock"]["durationTicks"])
        out[row["name"]] = Brief("", "en", scene, revision(scene), everything, None, cues, clock)
    return out


def brief_of(row: Mapping[str, Any]) -> Brief:
    b = scenes()[row["scene"]]
    viewer, before = row.get("viewer"), row.get("previous")
    return replace(
        b, text=row["text"], locale=row["locale"],
        viewer=None if viewer is None else Viewer(viewer.get("camera"), viewer.get("heading")),
        allowed=frozenset(row["allowed"]) if "allowed" in row else b.allowed,
        asked_at=replace(b.asked_at, revision=row["askedAt"]) if "askedAt" in row else b.asked_at,
        previous=None if before is None else Previous(before["target"], replace(b.asked_at, revision=before["revision"])),
    )  # fmt: skip


def cases(name: str) -> list[Case]:
    need(name in SETS, "PURPOSE_REFUSED", f"one of {', '.join(SETS)}")
    rows, labels = _file(f"{name}.v1.json")["cases"], _file(f"{name}.expected.v1.json")["expected"]
    need([r["id"] for r in rows] == [e["id"] for e in labels], "SAMPLE_REFUSED", "cases and labels do not belong together")
    return [Case(r["id"], brief_of(r), e) for r, e in zip(rows, labels, strict=True)]


# ---------------------------------------------------------------- what is compared


def by_rules(b: Brief) -> Answer:
    text = canonical(ground(b).to_json())
    got = json.loads(text)
    return Answer(got["decision"], got["code"], got["intents"], len(text.encode()))


def _constant(decision: Decision) -> Decider:
    return lambda _: Answer(decision, None, (), 0)


_GO = tuple("move shift turn face keep frame start delay deplace déplace tourne lance schieb dreh starte verschieb".split())
_STOP = ("delete", "remove", "add", "paint", "lock", "supprime", "entfern")


def by_keywords(b: Brief) -> Answer:
    """What a list of words does without looking at the scene."""
    text = b.text.lower()
    if any(w in text for w in _STOP):
        return Answer("REFUSE", "UNSUPPORTED_ACTION", (), 0)
    return Answer("PROCEED" if any(w in text for w in _GO) and any(c.isdigit() for c in text) else "ASK", None, (), 0)


DECIDERS: Final[Mapping[str, Decider]] = {
    "rules": by_rules, "always-proceed": _constant("PROCEED"), "always-ask": _constant("ASK"), "keywords": by_keywords,
}  # fmt: skip

# ------------------------------------------------------------------------ scoring


def _value(intent: Mapping[str, Any], key: str) -> Any:
    found = intent.get(key)
    return found["value"] if isinstance(found, Mapping) else found


def right(want: Mapping[str, Any], got: Mapping[str, Any]) -> dict[str, bool]:
    """Field by field. A field that the label doesn't have is left out."""
    amount = want.get("quantity", want.get("clearance"))
    out = {
        "entity": (want["target"], want["reference"]) == (_value(got, "target"), _value(got, "reference")),
        "relation": (want["action"], want["relation"]) == (got["action"], _value(got, "relation")),
    }
    if want["frame"] or want["direction"]:
        out["frame"] = (want["frame"], want["direction"]) == (_value(got, "frame"), _value(got, "direction"))
    if amount or want.get("gap"):
        out["quantity"] = (amount, want.get("gap")) == (_value(got, "quantity"), _value(got, "gap"))
    if "tick" in want:
        out["cue"] = want["tick"] == got["tick"]
    if "to" in want:
        at = (got["op"] or {}).get("position")
        out["place"] = at is not None and all(abs(at[k] - v) <= TOLERANCE for k, v in zip("xz", want["to"], strict=True))
    if "yaw" in want:
        turn = (got["op"] or {}).get("rotation")
        out["place"] = turn is not None and abs((turn["y"] - want["yaw"] + 540) % 360 - 180) <= 1e-3
    return out


def _rate(good: int, of: int) -> dict[str, Json]:
    span = wilson(good, of)
    return {"right": good, "of": of, "rate": good / of if of else None, "wilson95": None if span is None else [round(v, 4) for v in span]}


def measure(name: str, decider: str = "rules") -> dict[str, Json]:
    decide = DECIDERS[decider]
    found = cases(name)
    # The scenes and word lists are read once and not counted.
    decide(found[0].brief)
    counts: Counter[tuple[str, str]] = Counter()
    parts: dict[str, Counter[bool]] = {f: Counter() for f in FIELDS}
    false_go: Counter[str] = Counter()
    families: dict[str, Counter[bool]] = {}
    locales: dict[str, Counter[bool]] = {}
    sizes, times = [], []
    exact = reasons = refusals = 0
    failed: list[Json] = []
    for c in found:
        start = time.perf_counter()
        got = decide(c.brief)
        times.append((time.perf_counter() - start) * 1000)
        sizes.append(got.size)
        want = c.expected
        counts[want["decision"], got.decision] += 1
        ok = got.decision == want["decision"]
        fields: list[Json] = []
        if want["decision"] == "PROCEED":
            same = len(want["intents"]) == len(got.intents)
            for n, w in enumerate(want["intents"]):
                empty = {"action": None, "op": None, "tick": None}
                marks = right(w, got.intents[n] if same else empty)
                for f, good in marks.items():
                    parts[f][good] += 1
                    if not good:
                        fields.append(f)
            ok = ok and same and not fields
        else:
            refusals += 1
            reasons += ok and got.code in want["codes"]
            ok = ok and got.code in want["codes"]
            if got.decision == "PROCEED":
                false_go[want["must"]] += 1
        exact += ok
        families.setdefault(want["family"], Counter())[ok] += 1
        locales.setdefault(c.brief.locale, Counter())[ok] += 1
        if not ok:
            failed.append({
                "id": c.id, "text": c.brief.text, "wanted": want["decision"], "codes": want.get("codes"),
                "got": got.decision, "code": got.code, "fields": fields,
            })  # fmt: skip
    times.sort()
    sizes.sort()
    must = Counter(c.expected["must"] for c in found)
    gates = {m: {"falseProceeds": false_go[m], "of": must[m], "holds": false_go[m] == 0} for m in MANDATORY}
    decided = sum(counts[d, d] for d in DECISIONS)
    files = [f"{name}.v1.json", f"{name}.expected.v1.json", "scenes.v1.json"]
    return {
        "set": name, "decider": decider, "files": {f: sha256_hex((CONTRACTS / f).read_bytes()) for f in files}, "cases": len(found),
        "decision": _rate(decided, len(found)), "exact": _rate(exact, len(found)), "reason": _rate(reasons, refusals),
        "proceedExact": _rate(_exact_go(found, failed), sum(counts["PROCEED", d] for d in DECISIONS)),
        "fields": {f: _rate(n[True], n.total()) for f, n in parts.items()}, 
        "matrix": {w: {d: counts[w, d] for d in DECISIONS} for w in DECISIONS},
        "falseProceeds": sum(false_go.values()), "mandatory": {**gates},
        "families": {k: _rate(n[True], n.total()) for k, n in sorted(families.items())}, 
        "locales": {k: _rate(n[True], n.total()) for k, n in sorted(locales.items())},
        "latencyMs": {"p50": times[len(times) // 2], "p95": times[min(len(times) - 1, int(len(times) * 0.95))], "max": times[-1]},
        "outputBytes": {"p50": sizes[len(sizes) // 2], "p95": sizes[min(len(sizes) - 1, int(len(sizes) * 0.95))], "max": sizes[-1]},
        "targets": {k: {"least": v, "met": _met(k, v, decided, exact, len(found))} for k, v in TARGETS.items()},
        "meetsGates": all(g["holds"] for g in gates.values()), "failures": failed,
    }  # fmt: skip


def _exact_go(found: Sequence[Case], failed: Sequence[Json]) -> int:
    bad = {f["id"] for f in failed if isinstance(f, Mapping)}
    return sum(c.expected["decision"] == "PROCEED" and c.id not in bad for c in found)


def _met(name: str, least: float, decided: int, exact: int, of: int) -> bool:
    return {"decision": decided, "exact": exact}[name] / of >= least


def main(argv: Sequence[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="python -m scenographist_ml.brief_comparison.evaluate", description=__doc__)
    p.add_argument("--set", choices=SETS, default="dev")
    p.add_argument("--decider", choices=[*DECIDERS], default="rules")
    p.add_argument("--failures", action="store_true", help="also list every case that is not right")
    args = p.parse_args(argv)
    report = measure(args.set, args.decider)
    if not args.failures:
        report["failures"] = len(report["failures"])  # type: ignore[arg-type]
    sys.stdout.write(json.dumps(report, indent=1, ensure_ascii=False) + "\n")
    return 0 if report["meetsGates"] else 2


if __name__ == "__main__":
    raise SystemExit(main())
