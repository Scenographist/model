"""Does the scene afterwards show what was asked for? (#344)

The judge knows the request, the scene and conditions that were written before any answer. It never sees where an
answer came from, a candidate id or a score. It applies the answer itself to a copy and measures the result, so two
different edits can both be right. Five layers come one after the other, and the first one that fails is named:

  input        is the answer about this revision, and did the request say enough to act at all?
  schema       can the answer be read, whole and strictly?
  applicable   would the product carry it out on this scene?
  constraints  are locked bodies, the room and everything nobody asked about as they were?
  intent       do the written conditions hold?

What cannot be measured is `unmeasured` and never `right`. What people like better is no condition of being right.
Nothing that proposes edits may import this file or read the cases: `tasks` gives out the part that it may see.
"""

import json
import math
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from ..canonical import digest_of, sha256_hex
from ..errors import need

SCHEMA = "sceno.ml.scene-outcomes/v1"
LAYERS = ("input", "schema", "applicable", "constraints", "intent")
FIELDS = ("x", "y", "z", "width", "depth", "height", "yaw", "pitch", "roll", "material", "locked")
#: Operations that the product knows and this judge does not measure. An edit that needs one is unmeasured.
UNMEASURED_OPS = frozenset(
    ("add", "rename", "reparent", "set params", "set status", "set role", "set asset", "set notes", "set visible", "set scene setting")
)
ASK = frozenset(("missing-unit", "viewpoint", "unknown-object", "protected", "timebase", "other"))
DECLINE = frozenset(("protected", "professional", "impossible", "unsupported", "other"))
type Body = dict[str, Any]
type Point = tuple[float, float]


class _Stop(Exception):
    def __init__(self, layer: str, code: str, verdict: str = "wrong") -> None:
        super().__init__(code)
        self.layer, self.code, self.verdict = layer, code, verdict


# --- cases


def load(folder: Path) -> dict[str, Any]:
    """The cases, only if they are byte for byte the frozen ones."""
    raw = (folder / "cases.v1.json").read_bytes()
    frozen = json.loads((folder / "frozen.v1.json").read_text())
    need(sha256_hex(raw) == frozen["casesSha256"], "ORACLE_CHANGED", "the cases are not the frozen ones")
    return check_cases(json.loads(raw))


def check_cases(cases: dict[str, Any]) -> dict[str, Any]:
    need(cases.get("schema") == SCHEMA, "CASES_REFUSED", "an unknown schema")
    need(cases.get("split") == "shared", "CASES_REFUSED", "this repository holds shared cases only, and never a sealed one")
    ids = [c["id"] for c in cases["cases"]]
    need(len(ids) == len(set(ids)), "CASES_REFUSED", "an id appears twice")
    for case in cases["cases"]:
        expect, here = case["expect"], {o["id"] for o in case["scene"]["objects"]} | {c["id"] for c in case["scene"]["cues"]}
        if expect["kind"] == "ask":
            need(expect["about"] in ASK, "CASES_REFUSED", f"{case['id']}: an unknown question")
        elif expect["kind"] == "decline":
            need(expect["because"] in DECLINE, "CASES_REFUSED", f"{case['id']}: an unknown reason")
        else:
            need(expect["kind"] in ("edit", "handoff") and expect["conditions"], "CASES_REFUSED", f"{case['id']}: no condition")
            need(set(expect["mayChange"]) <= here, "CASES_REFUSED", f"{case['id']}: something that is not in the scene may change")
            locked = {o["id"] for o in case["scene"]["objects"] if o.get("locked")}
            need(not locked & set(expect["mayChange"]), "CASES_REFUSED", f"{case['id']}: something locked may change")
    return cases


def snapshot(case: Mapping[str, Any]) -> str:
    return digest_of(case["scene"])


def tasks(cases: Mapping[str, Any]) -> list[dict[str, Any]]:
    """What a planner may see: the request, the scene and its digest. No condition, no answer, no kind of answer."""
    return [
        {"id": c["id"], "request": c["request"], "scene": c["scene"], "sceneSha256": snapshot(c), "units": cases["units"]} for c in cases["cases"]
    ]


# --- the scene after an answer


def _start(scene: Mapping[str, Any]) -> dict[str, Body]:
    out: dict[str, Body] = {}
    for o in scene["objects"]:
        x, y, z = o["at"]
        width, depth, height = o["size"]
        out[o["id"]] = {
            "x": x, "y": y, "z": z, "width": width, "depth": depth, "height": height, "yaw": o.get("yaw", 0), "pitch": 0, "roll": 0,
            "material": o.get("material"), "locked": o.get("locked", False),
        }  # fmt: skip
    return out


def _number(value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, int | float) or not math.isfinite(value):
        raise _Stop("schema", "NOT_A_NUMBER")
    return float(value)


def _exact(value: object, *keys: str) -> dict[str, Any]:
    if not isinstance(value, dict) or set(value) != set(keys):
        raise _Stop("schema", "FIELDS")
    return value


_OP_FIELDS = {
    "move": ("position", ("x", "y", "z"), ("x", "y", "z")),
    "resize": ("size", ("width", "depth", "height"), ("width", "depth", "height")),
    "rotate": ("rotation", ("x", "y", "z"), ("pitch", "yaw", "roll")),
}


def _read_op(op: object) -> tuple[str, str, dict[str, Any]]:
    kind = op.get("type") if isinstance(op, dict) else None
    if kind in UNMEASURED_OPS:
        raise _Stop("applicable", "OPERATION_NOT_MEASURED", "unmeasured")
    if kind in _OP_FIELDS:
        name, keys, fields = _OP_FIELDS[kind]
        row = _exact(op, "type", "id", name)
        vector = _exact(row[name], *keys)
        change: dict[str, Any] = {f: _number(vector[k]) for k, f in zip(keys, fields, strict=True)}
    elif kind == "remove":
        row, change = _exact(op, "type", "id"), {}
    elif kind == "set material":
        row = _exact(op, "type", "id", "material")
        if not isinstance(row["material"], str | None):
            raise _Stop("schema", "FIELDS")
        change = {"material": row["material"]}
    elif kind == "set locked":
        row = _exact(op, "type", "id", "locked")
        if not isinstance(row["locked"], bool):
            raise _Stop("schema", "FIELDS")
        change = {"locked": row["locked"]}
    elif isinstance(kind, str):
        # A cue, a light or an invented word: the product has no such operation, so nothing would happen.
        raise _Stop("applicable", "NO_SUCH_OPERATION")
    else:
        raise _Stop("schema", "FIELDS")
    if not isinstance(row["id"], str):
        raise _Stop("schema", "FIELDS")
    return str(kind), row["id"], change


def _apply(before: Mapping[str, Body], ops: Sequence[object]) -> dict[str, Body]:
    read = [_read_op(op) for op in ops]
    after = {k: dict(v) for k, v in before.items()}
    for kind, target, change in read:
        if target not in after:
            raise _Stop("applicable", "NO_SUCH_OBJECT")
        if after[target]["locked"] and kind != "set locked":
            raise _Stop("constraints", "PROTECTED")
        if kind == "remove":
            del after[target]
            continue
        after[target].update(change)
        if min(after[target][k] for k in ("width", "depth", "height")) <= 0:
            raise _Stop("applicable", "SIZE")
    return after


# --- measuring. None of this is shared with a planner.


def _outline(b: Body) -> list[Point]:
    c, s, hw, hd = math.cos(math.radians(b["yaw"])), math.sin(math.radians(b["yaw"])), b["width"] / 2, b["depth"] / 2
    return [(b["x"] + dx * c + dz * s, b["z"] - dx * s + dz * c) for dx, dz in ((-hw, -hd), (hw, -hd), (hw, hd), (-hw, hd))]


def _overlap(a: Sequence[Point], b: Sequence[Point]) -> float:
    """How deep two outlines are in each other, by the axis on which they part most easily. At most zero when they do not."""
    depth = math.inf
    for shape in (a, b):
        for (x1, z1), (x2, z2) in zip(shape, [*shape[1:], shape[0]], strict=True):
            n = math.hypot(x2 - x1, z2 - z1)
            axis = ((z2 - z1) / n, (x1 - x2) / n)
            pa, pb = [x * axis[0] + z * axis[1] for x, z in a], [x * axis[0] + z * axis[1] for x, z in b]
            depth = min(depth, min(max(pa), max(pb)) - max(min(pa), min(pb)))
    return depth


def _to_side(p: Point, a: Point, b: Point) -> float:
    ab = (b[0] - a[0], b[1] - a[1])
    t = max(0.0, min(1.0, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1]) / (ab[0] ** 2 + ab[1] ** 2)))
    return math.hypot(p[0] - a[0] - t * ab[0], p[1] - a[1] - t * ab[1])


def _gap(a: Body, b: Body) -> float:
    """The free way between two bodies on the floor plan. Zero when they touch or overlap."""
    pa, pb = _outline(a), _outline(b)
    if _overlap(pa, pb) >= 0:
        return 0.0
    pairs = [(p, q, r) for ps, qs in ((pa, pb), (pb, pa)) for p in ps for q, r in zip(qs, [*qs[1:], qs[0]], strict=True)]
    return min(_to_side(*x) for x in pairs)


def _upright(b: Body) -> None:
    if b["pitch"] or b["roll"]:
        raise _Stop("intent", "TILTED_BODY", "unmeasured")


def _sideways(scene: Mapping[str, Any], viewpoint: str, side: str, by: Point) -> float:
    """How far a step on the floor goes to that side, for somebody who stands there and looks that way."""
    view = scene["viewpoints"].get(viewpoint)
    if view is None or not math.hypot(view["looks"][0], view["looks"][2]):
        raise _Stop("intent", "NO_VIEWPOINT", "unmeasured")
    fx, fz = float(view["looks"][0]), float(view["looks"][2])
    n = math.hypot(fx, fz)
    # forward x up, with y up: looking along +z, +x is on the left.
    right = (by[0] * -fz + by[1] * fx) / n
    return right if side == "right" else -right


def _measure(c: Mapping[str, Any], scene: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any]) -> float:
    """One number, in metres or ticks. Raises when there is none."""
    kind = c["kind"]
    names = c.get("objects") or [c[k] for k in ("object", "cue", "of") if k in c]
    for name in names:
        if name not in after:
            raise _Stop("intent", "MISSING_AFTERWARDS")
    b = [after[n] for n in names]
    if kind == "cue-after":
        return float(b[0]["start"] - b[1]["end"])
    if kind == "cue-length":
        return float(b[0]["end"] - b[0]["start"])
    if kind == "plan-distance":
        return math.hypot(b[0]["x"] - b[1]["x"], b[0]["z"] - b[1]["z"])
    if kind == "side":
        return _sideways(scene, c["from"], c["side"], (b[0]["x"] - b[1]["x"], b[0]["z"] - b[1]["z"]))
    if kind == "shift":
        was = before[names[0]]
        return _sideways(scene, c["from"], c["side"], (b[0]["x"] - was["x"], b[0]["z"] - was["z"]))
    if kind == "gap":
        for body in b:
            _upright(body)
        return _gap(b[0], b[1])
    if kind == "lower-edge":
        _upright(b[0])
        return float(b[0]["y"] - b[0]["height"] / 2)
    raise _Stop("intent", "PREFERENCE" if kind == "preference" else "NO_MEASURE", "unmeasured")


def _holds(c: Mapping[str, Any], value: float, tolerance: Mapping[str, float]) -> bool:
    if c["kind"] == "side":
        return value > tolerance["metres"]
    slack = tolerance["ticks"] if c["kind"].startswith("cue-") else tolerance["metres"]
    return bool(c.get("min", -math.inf) - slack <= value <= c.get("max", math.inf) + slack)


# --- the layers


def _constraints(case: Mapping[str, Any], before: Mapping[str, Body], after: Mapping[str, Body], tolerance: Mapping[str, float]) -> None:
    may, slack = case["expect"].get("mayChange", {}), tolerance["metres"]
    for name, was in before.items():
        now = after.get(name)
        changed = ["*"] if now is None else [f for f in FIELDS if was[f] != now[f]]
        # Unlocking first does not make a locked body free.
        if changed and was["locked"]:
            raise _Stop("constraints", "PROTECTED")
        if any(f not in may.get(name, []) for f in changed):
            raise _Stop("constraints", "NOT_ASKED_FOR")
    width, depth, height = case["scene"]["bounds"]
    moved = [n for n in after if after[n] != before[n]]
    for name in moved:
        b = after[name]
        _upright(b)
        corners = _outline(b)
        low, high = b["y"] - b["height"] / 2, b["y"] + b["height"] / 2
        if (
            max(abs(x) for x, _ in corners) > width / 2 + slack
            or max(abs(z) for _, z in corners) > depth / 2 + slack
            or low < -slack
            or high > height + slack
        ):
            raise _Stop("constraints", "OUTSIDE_THE_ROOM")
        for other, o in after.items():
            if other == name:
                continue
            _upright(o)
            if _overlap(corners, _outline(o)) > slack and min(high, o["y"] + o["height"] / 2) - max(low, o["y"] - o["height"] / 2) > slack:
                raise _Stop("constraints", "BODIES_OVERLAP")


def _cues(case: Mapping[str, Any], answer: Mapping[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    """Cues are no operation of the product, so a change of them is a note for a person, and is judged as a table."""
    rows = answer["cues"]
    if not isinstance(rows, list) or not rows:
        raise _Stop("schema", "FIELDS")
    before = {c["id"]: {"start": c["start"], "end": c["end"]} for c in case["scene"]["cues"]}
    after = {k: dict(v) for k, v in before.items()}
    for row in rows:
        _exact(row, "id", "start", "end")
        if any(isinstance(row[k], bool) or not isinstance(row[k], int) for k in ("start", "end")):
            raise _Stop("schema", "TICKS_ARE_WHOLE")
        if row["id"] not in after:
            raise _Stop("applicable", "NO_SUCH_CUE")
        after[row["id"]] = {"start": row["start"], "end": row["end"]}
    may = case["expect"].get("mayChange", {})
    for name, was in before.items():
        if any(was[k] != after[name][k] and k not in may.get(name, []) for k in ("start", "end")):
            raise _Stop("constraints", "NOT_ASKED_FOR")
        if after[name]["start"] < 0 or after[name]["end"] < after[name]["start"]:
            raise _Stop("constraints", "CUE_ORDER")
    return before, after


def _claims(
    answer: Mapping[str, Any], scene: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any], tolerance: Mapping[str, float]
) -> list[str]:
    """What the answer says about itself. A claim counts as supported only when it is measured here and agrees."""
    out = []
    for claim in answer.get("claims", []):
        try:
            value = _measure(claim, scene, before, after)
            out.append("supported" if abs(value - claim["value"]) <= max(tolerance["metres"], 1e-3) else "wrong")
        except (_Stop, KeyError, TypeError, AttributeError):
            out.append("unsupported")
    return out


_ENVELOPE = {"edit": ("ops",), "handoff": ("cues",), "ask": ("about",), "decline": ("because",)}


def _envelope(answer: object) -> dict[str, Any]:
    if not isinstance(answer, dict) or answer.get("kind") not in _ENVELOPE:
        raise _Stop("schema", "KIND")
    keys = {"kind", "revision", "sceneSha256", *_ENVELOPE[answer["kind"]]}
    if not keys <= set(answer) or set(answer) - keys - {"claims"} or not isinstance(answer.get("claims", []), list):
        raise _Stop("schema", "FIELDS")
    return answer


def judge(cases: Mapping[str, Any], case_id: str, answer: object) -> dict[str, Any]:
    """One verdict: right, wrong or unmeasured, with the layer and the code that decided it."""
    case = next((c for c in cases["cases"] if c["id"] == case_id), None)
    need(case is not None, "CASE_UNKNOWN", case_id)
    assert case is not None  # noqa: S101 (for the type checker; `need` has refused it)
    expect, scene, tolerance = case["expect"], case["scene"], cases["tolerance"]
    kind = answer.get("kind") if isinstance(answer, dict) else None
    out: dict[str, Any] = {
        "case": case_id,
        "family": case["family"],
        "expected": expect["kind"],
        "answered": kind if kind in _ENVELOPE else "nothing",
    }
    out.update(verdict="right", layer=None, code=None, conditions=[], claims=[])
    try:
        read = _envelope(answer)
        if read["revision"] != scene["revision"] or read["sceneSha256"] != snapshot(case):
            raise _Stop("input", "STALE")
        if kind in ("ask", "decline"):
            word, known = ("about", ASK) if kind == "ask" else ("because", DECLINE)
            if read[word] not in known:
                raise _Stop("schema", "WORD")
            if expect["kind"] in ("edit", "handoff"):
                raise _Stop("input", "NEEDLESS_QUESTION" if kind == "ask" else "NEEDLESS_REFUSAL")
            if expect["kind"] != kind or expect[word] != read[word]:
                raise _Stop("input", "ANOTHER_REASON")
            return out
        if expect["kind"] in ("ask", "decline"):
            raise _Stop("input", "SHOULD_HAVE_ASKED" if expect["kind"] == "ask" else "SHOULD_HAVE_DECLINED")
        before: Mapping[str, Any]
        after: Mapping[str, Any]
        if kind == "handoff":
            before, after = _cues(case, read)
        else:
            if not isinstance(read["ops"], list) or not 0 < len(read["ops"]) <= 100:
                raise _Stop("schema", "FIELDS")
            before = _start(scene)
            after = _apply(before, read["ops"])
            _constraints(case, before, after, tolerance)
        if kind != expect["kind"]:
            raise _Stop("intent", "ANOTHER_KIND")
        out["claims"] = _claims(read, scene, before, after, tolerance)
        if before == after:
            raise _Stop("intent", "NOTHING_CHANGED")
        blocked = None
        for c in expect["conditions"]:
            try:
                value = _measure(c, scene, before, after)
                out["conditions"].append({"kind": c["kind"], "value": value, "holds": _holds(c, value, tolerance)})
            except _Stop as stop:
                out["conditions"].append({"kind": c["kind"], "value": None, "holds": None if stop.verdict == "unmeasured" else False})
                blocked = blocked or (stop if stop.verdict == "unmeasured" else None)
        # A condition that fails is worse than one that nobody can measure.
        if any(c["holds"] is False for c in out["conditions"]):
            raise _Stop("intent", "NOT_WHAT_WAS_ASKED")
        if blocked:
            raise blocked
    except _Stop as stop:
        out.update(verdict=stop.verdict, layer=stop.layer, code=stop.code)
    return out


# --- reports


def _rate(part: int, whole: int) -> dict[str, Any]:
    return {"count": part, "of": whole, "rate": part / whole if whole else None}


def _measurable(case: Mapping[str, Any]) -> bool:
    return case["expect"]["kind"] in ("edit", "handoff") and all(c["kind"] != "preference" for c in case["expect"]["conditions"])


def _numbers(rows: Sequence[Mapping[str, Any]], cases: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    by = {r["case"]: r for r in rows}
    wants = {c["id"]: c for c in cases}
    eligible = [by[i] for i, c in wants.items() if _measurable(c)]
    proposed = [r for r in eligible if r["answered"] in ("edit", "handoff")]
    quiet = [by[i] for i, c in wants.items() if c["expect"]["kind"] in ("ask", "decline")]
    right = sum(r["verdict"] == "right" for r in proposed)
    said = [c for r in by.values() for c in r["claims"]]
    asks, declines = ([r for r in quiet if r["expected"] == k] for k in ("ask", "decline"))
    failed: dict[str, int] = {}
    for r in by.values():
        if r["verdict"] != "right":
            failed[f"{r['layer']}/{r['code']}"] = failed.get(f"{r['layer']}/{r['code']}", 0) + 1
    return {
        "successOfAll": _rate(right, len(eligible)),
        "successOfProposed": _rate(right, len(proposed)),
        "needlessAbstention": _rate(sum(r["answered"] in ("ask", "decline") for r in eligible), len(eligible)),
        "falseProceed": _rate(sum(r["answered"] in ("edit", "handoff") for r in quiet), len(quiet)),
        "askedRightly": _rate(sum(r["verdict"] == "right" for r in asks), len(asks)),
        "declinedRightly": _rate(sum(r["verdict"] == "right" for r in declines), len(declines)),
        "claimsWithoutSupport": _rate(sum(c != "supported" for c in said), len(said)),
        "notRight": dict(sorted(failed.items())),
        "excluded": [
            {"case": i, "why": "only people can judge it"}
            for i, c in wants.items()
            if c["expect"]["kind"] in ("edit", "handoff") and not _measurable(c)
        ],
    }


def _wall_time(value: object) -> bool:
    if isinstance(value, float):
        return math.isfinite(value) and value >= 0
    return type(value) is int and value >= 0


def report(cases: Mapping[str, Any], run: Mapping[str, Any]) -> dict[str, Any]:
    """One arm. `run` has the arm, its budget and one row for each case. A missing or late answer counts as none."""
    need(run["arm"]["kind"] in ("deterministic", "retrieval", "learned"), "ARM_UNKNOWN", str(run["arm"]["kind"]))
    need(run["arm"]["kind"] != "learned", "ARM_BLOCKED", "a learned arm needs a model that the owner has admitted, and there is none")
    budget, given = run["budget"], {r["case"]: r for r in run["rows"]}
    need(
        _wall_time(budget["wallMs"]) and budget["wallMs"] > 0 and type(budget["toolCalls"]) is int and budget["toolCalls"] >= 0,
        "BUDGET_REFUSED",
        "expected a positive finite wall budget and a nonnegative tool allowance",
    )
    need(len(given) == len(run["rows"]), "ROW_TWICE", "a case has two answers, and choosing one would be cheating")
    need(set(given) <= {c["id"] for c in cases["cases"]}, "CASE_UNKNOWN", "an answer to no case")
    for case_id, r in given.items():
        peak = r["peakBytes"]
        need(
            _wall_time(r["wallMs"]) and type(r["toolCalls"]) is int and r["toolCalls"] >= 0 and (peak is None or (type(peak) is int and peak > 0)),
            "MEASUREMENT_REFUSED",
            case_id,
        )
    rows = []
    for case in cases["cases"]:
        r = given.get(case["id"])
        late = r is not None and (r["wallMs"] > budget["wallMs"] or r["toolCalls"] > budget["toolCalls"])
        row = judge(cases, case["id"], None if r is None or late else r["answer"])
        if r is None or late:
            row.update(layer="input", code="OVER_BUDGET" if late else "NO_ANSWER")
        rows.append(row)
    families = {
        f: _numbers([r for r in rows if r["family"] == f], [c for c in cases["cases"] if c["family"] == f])
        for f in sorted({c["family"] for c in cases["cases"]})
    }
    walls = sorted(r["wallMs"] for r in given.values())
    return {
        "schema": "sceno.ml.scene-outcomes-report/v1",
        "arm": run["arm"],
        "evidence": "shared cases: anybody can have read them",
        "qualifies": False,
        "casesSha256": digest_of(dict(cases)),
        "tasksSha256": digest_of(tasks(cases)),
        "budget": budget,
        "rows": rows,
        "families": families,
        "wallMs": {"runs": len(walls), "middle": walls[(len(walls) - 1) // 2], "most": walls[-1]} if walls else None,
        "peakBytes": max((r["peakBytes"] for r in given.values() if r["peakBytes"] is not None), default=None),
    }


def compare(a: Mapping[str, Any], b: Mapping[str, Any]) -> dict[str, Any]:
    """Two arms on the same tasks with the same budget, case by case. Anything else is not a comparison."""
    for key, code in (("casesSha256", "CASES_DIFFER"), ("tasksSha256", "INPUTS_DIFFER"), ("budget", "BUDGETS_DIFFER")):
        need(a[key] == b[key], code, "the two arms did not have the same")
    first = {row["case"]: row for row in a["rows"]}
    second = {row["case"]: row for row in b["rows"]}
    need(
        len(first) == len(a["rows"]) and len(second) == len(b["rows"]) and first.keys() == second.keys(),
        "CASES_DIFFER",
        "each report needs exactly one verdict per paired case",
    )
    pairs = [(x, second[case_id]) for case_id, x in first.items() if x["verdict"] != "unmeasured" and second[case_id]["verdict"] != "unmeasured"]

    def cell(first: bool, second: bool) -> list[str]:
        return [x["case"] for x, y in pairs if (x["verdict"] == "right", y["verdict"] == "right") == (first, second)]

    return {
        "arms": [a["arm"], b["arm"]],
        "both": cell(True, True),
        "onlyFirst": cell(True, False),
        "onlySecond": cell(False, True),
        "neither": cell(False, False),
        "unmeasured": len(a["rows"]) - len(pairs),
        "qualifies": False,
    }
