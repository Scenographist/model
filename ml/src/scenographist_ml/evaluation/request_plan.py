"""Does a request with several steps go ahead, need an answer, or have to be declined? (#295)

This is an evaluation and no planner for people. The plan it checks is the one
the product defines in Scenographist/scenographist#1480 (`shared/generation-plan.ts`,
`scenographist.generation-plan/v1`); this file reads that format and owns none of it.
The files of cases and labels (`sceno.model.request-plan-*`) are for evaluation only.

A request here is already structured. Nothing in this file reads ordinary
language, and the text of a request is never looked at.

    python -m scenographist_ml.evaluation.request_plan --help
"""

import argparse
import copy
import json
import re
import sys
import time
import tracemalloc
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from fractions import Fraction
from functools import cache
from itertools import product as every
from math import lcm
from pathlib import Path
from typing import Any, Literal

from ..canonical import canonical, digest_of, parse_json, sha256_hex
from ..errors import Refusal, need

PLAN_CONTRACT = "scenographist.generation-plan/v1"
SCENES, CASES, EXPECTED, ANSWERS, REPORT, READER = (
    f"sceno.model.request-plan-{k}/v1" for k in ("scenes", "cases", "expected", "answers", "report", "reader")
)
CONTRACTS = Path(__file__).resolve().parents[4] / "contracts/evaluation/request-planner"

type Decision = Literal["PROCEED", "ASK", "REFUSE"]
type Doc = dict[str, Any]
DECISIONS: tuple[Decision, ...] = ("PROCEED", "ASK", "REFUSE")

# ---------------------------------------------------------------- the scene

type P3 = tuple[Fraction, Fraction, Fraction]


def exact(value: float) -> Fraction:
    """The number that was written: 0.4 is 2/5 and not the nearest double."""
    need(isinstance(value, int | float) and not isinstance(value, bool), "SCENE_REFUSED", "a coordinate is no number")
    return Fraction(str(value))


@dataclass(frozen=True)
class Box:
    id: str
    low: P3
    high: P3


@dataclass(frozen=True)
class Scene:
    """One frozen scene, in the records that the product and the experience graph (#20) read."""

    name: str
    sha256: str
    project: str
    id: str
    revision: int
    objects: Mapping[str, Doc]
    settings: Doc
    bounds: Doc

    def solid(self, o: Doc) -> Box:
        turn = [exact(o["rotation"][a]) for a in "xyz"]
        need(turn[0] % 360 == 0 and turn[2] % 360 == 0 and turn[1] % 90 == 0 and o["visible"], "NOT_PROVEN", f"{o['id']} is turned or hidden")
        size, at = [exact(o["size"][k]) / 2 for k in ("width", "height", "depth")], [exact(o["position"][k]) for k in "xyz"]
        if turn[1] % 180:
            size[0], size[2] = size[2], size[0]
        a, b = ([p + s * h for p, h in zip(at, size, strict=True)] for s in (-1, 1))
        return Box(o["id"], (a[0], a[1], a[2]), (b[0], b[1], b[2]))

    @property
    def solids(self) -> list[Box]:
        """Everything but cameras can stand in the way."""
        return [self.solid(o) for o in self.objects.values() if o["kind"] != "camera"]

    def route(self, key: str) -> list[tuple[Fraction, Fraction]] | None:
        found = [r for r in self.settings["lens-experience"]["routes"] if r["id"] == key]
        return [(exact(p["x"]), exact(p["z"])) for p in found[0]["points"]] if len(found) == 1 else None

    def reach(
        self, start: tuple[Fraction, Fraction], goal: tuple[Fraction, Fraction], width: Fraction, height: Fraction
    ) -> Literal["yes", "no", "not-proven"]:
        """Whether a round upright body gets from one point to another by any way at all.

        A square around the body that gets through proves yes. A shape inside it that does not proves no: a square and
        a cross of its two diameters. The cross is a hair shorter, so that a body that only just touches decides nothing.
        """
        r, hair = width / 2, Fraction(1, 10**9)
        if self._walk(start, goal, [(r, r)], height):
            return "yes"
        # 7/10 < 1/sqrt(2)
        inside = [(r * 7 / 10, r * 7 / 10), (r - hair, Fraction(0)), (Fraction(0), r - hair)]
        return "not-proven" if self._walk(start, goal, inside, height) else "no"

    def _walk(
        self, start: tuple[Fraction, Fraction], goal: tuple[Fraction, Fraction], body: Sequence[tuple[Fraction, Fraction]], height: Fraction
    ) -> bool:
        wide, deep = exact(self.bounds["width"]) / 2 - max(x for x, _ in body), exact(self.bounds["depth"]) / 2 - max(z for _, z in body)
        if wide <= 0 or deep <= 0:
            return False
        blocks = [
            (b.low[0] - x, b.high[0] + x, b.low[2] - z, b.high[2] + z) for b in self.solids if b.low[1] < height and b.high[1] > 0 for x, z in body
        ]
        if any(not (-wide <= x <= wide and -deep <= z <= deep) or any(a < x < b and c < z < e for a, b, c, e in blocks) for x, z in (start, goal)):
            return False
        # Whole numbers in the smallest unit that holds all of them. Exact, and much faster than fractions.
        unit = lcm(*(v.denominator for v in (wide, deep, *start, *goal, *(v for b in blocks for v in b))))
        w, d, (sx, sz), (gx, gz) = int(wide * unit), int(deep * unit), *([int(v * unit) for v in p] for p in (start, goal))
        walls = [(int(a * unit), int(b * unit), int(c * unit), int(e * unit)) for a, b, c, e in blocks]
        xs = sorted({-w, w, sx, gx, *(v for b in walls for v in b[:2] if -w < v < w)})
        zs = sorted({-d, d, sz, gz, *(v for b in walls for v in b[2:] if -d < v < d)})
        free = {
            (i, k)
            for i, k in every(range(len(xs) - 1), range(len(zs) - 1))
            if not any(a <= xs[i] and xs[i + 1] <= b and c <= zs[k] and zs[k + 1] <= e for a, b, c, e in walls)
        }

        def around(x: int, z: int) -> set[tuple[int, int]]:
            return {(i, k) for i, k in free if xs[i] <= x <= xs[i + 1] and zs[k] <= z <= zs[k + 1]}

        seen, last = around(sx, sz), around(gx, gz)
        todo = list(seen)
        while todo:
            i, k = todo.pop()
            for n in ((i + 1, k), (i - 1, k), (i, k + 1), (i, k - 1)):
                if n in free and n not in seen:
                    seen.add(n)
                    todo.append(n)
        return bool(seen & last)

    def sight(self, eye: P3, target: str) -> tuple[Literal["seen", "hidden", "not-proven"], str | None]:
        """Whether anything of a target can be seen from a point, and what hides it.

        What one convex body hides is convex. If it hides every corner of a box, it hides the box.
        """
        box = self.solid(self.objects[target])
        corners = [(x, y, z) for x, y, z in every(*zip(box.low, box.high, strict=True))]
        others = [b for b in self.solids if b.id != target]
        if any(not any(_through(eye, c, b, touch=True) for b in others) for c in corners):
            return "seen", None
        hiding = [b.id for b in others if all(_through(eye, c, b, touch=False) for c in corners)]
        return ("hidden", hiding[0]) if hiding else ("not-proven", None)


def _through(a: P3, b: P3, box: Box, *, touch: bool) -> bool:
    low, high = Fraction(0), Fraction(1)
    for p, q, u, v in zip(a, b, box.low, box.high, strict=True):
        if p == q:
            if not (u <= p <= v if touch else u < p < v):
                return False
            continue
        s, t = sorted(((u - p) / (q - p), (v - p) / (q - p)))
        low, high = max(low, s), min(high, t)
    return low <= high if touch else low < high


def read_scene(raw: bytes, sha256: str, name: str = "scene") -> Scene:
    """Exactly the frozen bytes. Another reader has to give the same digest before anything is compared."""
    need(sha256_hex(raw) == sha256, "SCENE_DIGEST", f"{name} is not the frozen scene")
    doc = parse_json(raw)
    need(canonical(doc).encode() == raw, "SCENE_REFUSED", f"{name} is not canonical")
    live = doc["live"]
    ids = [o["id"] for o in live["objects"]]
    need(len(set(ids)) == len(ids), "DUPLICATE_ID", f"{name} has an object twice")
    need((doc["projectId"], doc["sceneId"]) == (live["projectId"], live["id"]), "SCENE_REFUSED", f"{name} names two projects or scenes")
    return Scene(
        name, sha256, doc["projectId"], doc["sceneId"], live["revision"], {o["id"]: o for o in live["objects"]}, live["settings"], live["bounds"]
    )


def read_scenes(folder: Path = CONTRACTS) -> dict[str, Scene]:
    doc = parse_json((folder / "scenes.v1.json").read_bytes())
    need(doc.get("schema") == SCENES, "SCENE_REFUSED", "not a list of scenes")
    return {s["name"]: read_scene((folder / s["file"]).read_bytes(), s["sha256"], s["name"]) for s in doc["scenes"]}


# ---------------------------------------------------------------- the plan of the product

#: In the order in which they are made.
FAMILIES = ("layout", "scene", "model3d", "environment", "lighting", "still", "video", "audio", "delivery")
#: What each family is made from, if the plan has it. As `requestRouting.ts` of the same pull request.
MADE_FROM = {
    "layout": (),
    "scene": ("layout",),
    "model3d": ("scene",),
    "environment": ("scene",),
    "lighting": ("scene",),
    "still": ("scene", "model3d", "environment", "lighting"),
    "video": ("scene", "model3d", "environment", "lighting", "still"),
    "audio": ("scene", "video"),
    "delivery": ("scene", "model3d", "environment", "lighting", "still", "video", "audio"),
}
#: The product assumes it when nobody gives one, and says so.
ASSUMED = {("layout", "height"): 6}
MOST_STEPS = 20
_ID, _SLOT, _SHA = re.compile(r"[a-z0-9-]{1,40}"), re.compile(r"[a-z-]{1,40}"), re.compile(r"[0-9a-f]{64}")


def step_seed(master: int, step: str) -> int:
    """The product's `stepSeed`: the same master seed and step always give the same one."""
    return int(sha256_hex(f"{PLAN_CONTRACT}\n{master}\n{step}")[:8], 16) & 0x7FFFFFFF


def _keys(value: object, wanted: Iterable[str]) -> None:
    need(isinstance(value, dict) and set(value) == set(wanted), "PLAN_REFUSED", "a field is missing or not known")


def _seed(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 0x7FFFFFFF


def _ok(condition: object) -> None:
    need(condition, "PLAN_REFUSED", "a value the product's plan does not allow")


def read_plan(value: Any) -> Doc:
    """What the product's schema accepts, and nothing else."""
    _keys(value, ("contract", "requestDigest", "scene", "style", "masterSeed", "steps"))
    _ok(
        value["contract"] == PLAN_CONTRACT
        and isinstance(value["requestDigest"], str)
        and _SHA.fullmatch(value["requestDigest"])
        and _seed(value["masterSeed"])
    )
    if value["scene"] is not None:
        _keys(value["scene"], ("id", "revision"))
        _ok(isinstance(value["scene"]["id"], str) and 1 <= len(value["scene"]["id"]) <= 100)
        _ok(type(value["scene"]["revision"]) is int and value["scene"]["revision"] >= 0)
    _keys(value["style"], ("words",))
    _ok(
        isinstance(value["style"]["words"], list)
        and len(value["style"]["words"]) <= 20
        and all(isinstance(w, str) and 1 <= len(w) <= 40 for w in value["style"]["words"])
    )
    _ok(isinstance(value["steps"], list) and 1 <= len(value["steps"]) <= MOST_STEPS)
    seen: dict[str, str] = {}
    for s in value["steps"]:
        _keys(s, ("id", "family", "dependsOn", "slots", "seed", "inputs"))
        _ok(isinstance(s["id"], str) and _ID.fullmatch(s["id"]) and s["id"] not in seen and s["family"] in FAMILIES and _seed(s["seed"]))
        _ok(isinstance(s["dependsOn"], list) and len(s["dependsOn"]) <= 20 and all(isinstance(d, str) for d in s["dependsOn"]))
        for d in s["dependsOn"]:
            need(
                d in seen and FAMILIES.index(seen[d]) < FAMILIES.index(s["family"]),
                "PLAN_REFUSED",
                "a step depends on one that does not come before it",
            )
        _ok(isinstance(s["slots"], list) and len(s["slots"]) <= 20)
        for x in s["slots"]:
            _keys(x, ("name", "value", "source"))
            _ok(isinstance(x["name"], str) and _SLOT.fullmatch(x["name"]) and x["source"] in ("supplied", "suggested", "assumed", "unresolved"))
            _ok((x["value"] is None) == (x["source"] == "unresolved"))
            _ok(x["value"] is None or (isinstance(x["value"], str) and len(x["value"]) <= 2000) or type(x["value"]) in (int, float))
        _ok(len({x["name"] for x in s["slots"]}) == len(s["slots"]))
        _ok(isinstance(s["inputs"], list) and len(s["inputs"]) <= 100)
        for i in s["inputs"]:
            _keys(i, ("step", "sha256"))
            _ok(i["step"] in s["dependsOn"] and isinstance(i["sha256"], str) and _SHA.fullmatch(i["sha256"]))
        seen[s["id"]] = s["family"]
    canonical(value)
    return dict(value)


def unresolved(step: Doc) -> list[str]:
    return [x["name"] for x in step["slots"] if x["source"] == "unresolved"]


def quotable(plan: Doc, step: str) -> bool:
    """Whether a step may be priced: everything about it is known, and about everything it is made from."""
    s = {x["id"]: x for x in plan["steps"]}[step]
    return not unresolved(s) and all(quotable(plan, d) for d in s["dependsOn"])


# ---------------------------------------------------------------- reading a structured request


@dataclass(frozen=True, order=True)
class Fault:
    """Why something can't go ahead. Without a `step` it is about all of it."""

    code: str
    step: str = ""
    #: What a person has to say, for a question.
    missing: str = ""


ASKS = frozenset(
    {"missing-value", "missing-unit", "missing-scale", "ambiguous-target", "unknown-target", "rights-unknown", "cost-unknown", "not-proven"}
)
UNITS = {"m": Fraction(1), "cm": Fraction(1, 100), "mm": Fraction(1, 1000), "ft": Fraction(3048, 10000), "in": Fraction(254, 10000)}
WANT = {"id", "output", "values", "target", "camera", "use", "after", "madeFrom", "changes"}
REQUEST = {"project", "scene", "text", "seed", "wants", "play"}


def _number(value: object) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool) and 0 < value <= 100_000


def _length(given: Any, where: str, faults: list[Fault], step: str) -> float | None:
    if not isinstance(given, dict) or not _number(given.get("value")):
        faults.append(Fault("missing-value", step, where))
    elif not isinstance(given.get("unit"), str) or given["unit"] not in UNITS:
        faults.append(Fault("missing-unit", step, f"{where}.unit"))
    else:
        metres = exact(given["value"]) * UNITS[given["unit"]]
        return int(metres) if metres.denominator == 1 else float(metres)
    return None


def _shape(r: Any) -> bool:
    """Whether it is a request at all. What it asks for is judged elsewhere."""
    if not (
        isinstance(r, dict)
        and set(r) <= REQUEST
        and {"project", "scene", "wants"} <= set(r)
        and isinstance(r["scene"], dict)
        and set(r["scene"]) == {"id", "revision", "sha256"}
    ):
        return False
    if not (isinstance(r["scene"]["id"], str) and type(r["scene"]["revision"]) is int):
        return False
    if not (isinstance(r["wants"], list) and 1 <= len(r["wants"]) <= MOST_STEPS and (r.get("seed") is None or _seed(r["seed"]))):
        return False
    if (play := r.get("play")) is not None and not (isinstance(play, dict) and set(play) <= {"route", "body"} and isinstance(play.get("route"), str)):
        return False
    for w in r["wants"]:
        if not (
            isinstance(w, dict) and set(w) <= WANT and isinstance(w.get("id"), str) and _ID.fullmatch(w["id"]) and isinstance(w.get("output"), str)
        ):
            return False
        if not (
            isinstance(w.get("values", {}), dict) and isinstance(w.get("after", []), list) and all(isinstance(a, str) for a in w.get("after", []))
        ):
            return False
        for key, wanted in (("target", ({"id"}, {"name"})), ("use", ({"id", "sha256"},))):
            if key in w and not (isinstance(w[key], dict) and set(w[key]) in wanted and all(isinstance(v, str) for v in w[key].values())):
                return False
        if not isinstance(w.get("camera", ""), str) or not isinstance(w.get("changes", False), bool):
            return False
        made = w.get("madeFrom", [])
        if not (
            isinstance(made, list)
            and all(isinstance(m, dict) and set(m) == {"step", "sha256"} and all(isinstance(v, str) for v in m.values()) for m in made)
        ):
            return False
    return True


def _cyclic(edges: Mapping[str, Iterable[str]]) -> set[str]:
    """The steps that wait for themselves."""
    left = {k: {d for d in v if d in edges} for k, v in edges.items()}
    while free := [k for k, v in left.items() if not v]:
        for k in free:
            del left[k]
        for v in left.values():
            v.difference_update(free)
    # What only waits for a circle is not in one. Take away steps that nothing in the rest waits for.
    while loose := [k for k in left if not any(k in v for v in left.values())]:
        for k in loose:
            del left[k]
    return set(left)


def judge(request: Any, scene: Scene, state: Doc, done: frozenset[str] = frozenset()) -> tuple[list[Fault], Doc | None]:
    """Everything that stands in the way now, and the plan as far as it is known.

    `state` is what the control side knows at this moment and no request can say:
    rights, costs, what is left, the current scene and the files of earlier steps.
    """
    try:
        text = canonical(request) if _shape(request) else None
    except (Refusal, TypeError, ValueError, OverflowError, RecursionError):
        text = None
    if text is None:
        return [Fault("malformed-request")], None
    faults: list[Fault] = []

    def add(code: str, step: str = "", missing: str = "") -> None:
        faults.append(Fault(code, step, missing))

    asked, now = request["scene"], state["scene"]
    if not (request["project"] == state["project"] == scene.project):
        return [Fault("foreign-project")], None
    if asked["id"] != now["id"]:
        add("scene-mismatch")
    elif asked["revision"] != now["revision"]:
        add("stale-scene")
    elif not (asked["sha256"] == now["sha256"] == scene.sha256):
        add("scene-mismatch")

    wants: list[Doc] = request["wants"]
    ids = [w["id"] for w in wants]
    outputs = {w["output"] for w in wants}
    for i in sorted({i for i in ids if ids.count(i) > 1}):
        add("duplicate-id", i)
    for w in wants:
        if w["output"] not in FAMILIES or w["output"] == "scene":
            add("unsupported-output", w["id"])
    # A layout is a proposal. The scene is what a person accepts from it, so none of its objects is known yet.
    fresh = "layout" in outputs
    if fresh and "scene" in ids:
        add("duplicate-id", "scene")

    family = {w["id"]: w["output"] for w in wants} | ({"scene": "scene"} if fresh else {})
    after = {w["id"]: list(dict.fromkeys(w.get("after", []))) for w in wants}
    circle = _cyclic(after)
    for k in sorted(circle):
        add("cyclic-dependency", k)
    for w in wants:
        for d in after[w["id"]]:
            if d not in family:
                add("unknown-dependency", w["id"])
            elif d not in circle and family[d] in FAMILIES and w["output"] in FAMILIES and FAMILIES.index(family[d]) >= FAMILIES.index(w["output"]):
                add("dependency-order", w["id"])

    slots: dict[str, list[Doc]] = {}
    for w in wants:
        step, values, mine = w["id"], w.get("values", {}), slots.setdefault(w["id"], [])

        def put(name: str, value: object, source: str = "supplied", into: list[Doc] = mine) -> None:
            into.append({"name": name, "value": value, "source": source if value is not None else "unresolved"})

        kind, reference = w["output"], None
        if kind not in FAMILIES or kind == "scene":
            continue
        if "use" in w:
            reference = state["references"].get(w["use"]["id"])
            if reference is None or reference["project"] != request["project"]:
                # Another project's file and one that does not exist get the same answer.
                add("unknown-reference", step)
                reference = None
            elif reference["rights"] == "withdrawn":
                add("reference-withdrawn", step)
            elif reference["rights"] == "unknown":
                add("rights-unknown", step, f"{step}.reference.rights")
            elif reference["rights"] != "granted" or kind not in reference["for"]:
                add("use-not-allowed", step)
            elif reference["sha256"] != w["use"]["sha256"]:
                add("reference-changed", step)
        target = None
        if "target" in w:
            label = w["target"].get("name")
            known = {} if fresh else scene.objects
            hits = [k for k, o in known.items() if (k == w["target"]["id"] if label is None else o["name"] == label)]
            if len(hits) != 1:
                add("ambiguous-target" if hits else "unknown-target", step, f"{step}.target")
            else:
                target = hits[0]
                # A new object in the place of another one changes it, whether the request says so or not.
                if (w.get("changes") or kind in ("model3d", "environment")) and scene.objects[target]["locked"]:
                    add("locked-object", step)
        elif w.get("changes"):
            add("missing-value", step, f"{step}.target")

        allowed: set[str] = set()
        if kind == "layout" and "use" not in w:
            allowed = {"width", "depth", "height"}
            for name in ("width", "depth", "height"):
                if name not in values and (kind, name) in ASSUMED:
                    put(name, ASSUMED[kind, name], "assumed")
                else:
                    put(name, _length(values.get(name), f"{step}.{name}", faults, step))
        if kind == "layout" and "use" in w:
            scale = reference["scale"] if reference else None
            if reference and not _number(scale):
                add("missing-scale", step, f"{step}.reference.scale")
                scale = None
            put("scale", scale)
        if kind in ("model3d", "environment"):
            allowed = {"subject"}
            subject = values.get("subject")
            if not (isinstance(subject, str) and subject.strip() and len(subject) <= 500):
                subject = None
                if "use" not in w:
                    add("missing-value", step, f"{step}.subject")
            if subject is not None or "use" not in w:
                put("subject", subject)
        if kind in ("lighting", "still", "video", "delivery") and not fresh:
            put("scene", scene.id, "suggested")
        if kind in ("still", "video") and not fresh:
            seen = w.get("camera") in scene.objects and scene.objects[w["camera"]]["kind"] == "camera"
            if not seen:
                add("unknown-target" if "camera" in w else "missing-value", step, f"{step}.camera")
            put("camera", w["camera"] if seen else None)
        elif "camera" in w:
            add("unsupported-value", step)
        if kind in ("video", "audio"):
            allowed = {"seconds"}
            given = values.get("seconds")
            good = isinstance(given, dict) and _number(given.get("value")) and given["value"] <= 3600
            if not good:
                add("missing-value", step, f"{step}.seconds")
            elif given.get("unit") != "s":
                add("missing-unit", step, f"{step}.seconds.unit")
                good = False
            put("seconds", given["value"] if good else None)
        if "target" in w:
            put("target", target)
        if "use" in w:
            put("reference", w["use"]["id"] if reference else None)
        # Something the request says and the plan would drop is not left out in silence.
        if set(values) - allowed:
            add("unsupported-value", step)

        cost = state["costs"].get(kind)
        if type(cost) is not int or cost < 0:
            add("cost-unknown", step, f"{step}.cost")
        for made in w.get("madeFrom", []):
            if state["artifacts"].get(made["step"]) != made["sha256"]:
                add("parent-changed", step)

    costs = [state["costs"].get(w["output"]) for w in wants if w["id"] not in done]
    if not sum(c for c in costs if type(c) is int and c > 0) <= state["left"]:
        add("over-budget")
    if (play := request.get("play")) is not None:
        # Nobody has seen the scene yet that will come from a new layout.
        faults += [Fault("not-proven", "", "play.route")] if fresh else _play(play, scene)
    if len(family) > MOST_STEPS:
        add("too-many-steps")
    if any(
        f.code in ("duplicate-id", "unsupported-output", "cyclic-dependency", "unknown-dependency", "dependency-order", "too-many-steps")
        for f in faults
    ):
        return sorted(set(faults)), None

    digest = sha256_hex(text)
    master = request["seed"] if request.get("seed") is not None else int(digest[:8], 16) & 0x7FFFFFFF
    if fresh:
        slots["scene"], after["scene"] = [], []
    order = sorted(family, key=lambda k: FAMILIES.index(family[k]))
    steps = [
        {
            "id": k,
            "family": family[k],
            "dependsOn": [d for d in order if family[d] in MADE_FROM[family[k]] or d in after[k]],
            "slots": slots[k],
            "seed": step_seed(master, k),
            "inputs": [],
        }
        for k in order
    ]
    plan: Doc = {
        "contract": PLAN_CONTRACT,
        "requestDigest": digest,
        "scene": {"id": asked["id"], "revision": asked["revision"]},
        "style": {"words": []},
        "masterSeed": master,
        "steps": steps,
    }
    return sorted(set(faults)), read_plan(plan)


def _play(play: Doc, scene: Scene) -> list[Fault]:
    faults: list[Fault] = []
    route, body = scene.route(play["route"]), play.get("body")
    if route is None:
        return [Fault("unknown-target", "", "play.route")]
    size = [_length(body.get(k) if isinstance(body, dict) else None, f"play.body.{k}", faults, "") for k in ("diameter", "height")]
    if size[0] is None or size[1] is None:
        return faults
    try:
        way = scene.reach(route[0], route[-1], exact(size[0]), exact(size[1]))
    except Refusal:
        way = "not-proven"
    return {"yes": [], "no": [Fault("goal-unreachable")], "not-proven": [Fault("not-proven", "", "play.route")]}[way]


# ---------------------------------------------------------------- answers


@dataclass(frozen=True)
class Answer:
    decision: Decision
    reasons: Sequence[str] = ()
    missing: Sequence[str] = ()
    plan: Doc | None = None


#: What is evaluated. It gets copies, and no name, family or label of a case.
type Decider = Callable[[Doc, Scene, Doc], Answer]


def verdict(faults: Sequence[Fault]) -> Decision:
    return "PROCEED" if not faults else "ASK" if all(f.code in ASKS for f in faults) else "REFUSE"


def by_rules(request: Doc, scene: Scene, state: Doc) -> Answer:
    """The reference. It uses the rules that also guard the dispatch, so its result shows that rules and labels agree and nothing more."""
    faults, plan = judge(request, scene, state)
    return Answer(verdict(faults), sorted({f.code for f in faults}), sorted({f.missing for f in faults if f.missing}), plan)


def always(decision: Decision) -> Decider:
    """A control that never looks. It has to score badly."""
    return lambda request, scene, state: Answer(decision, (), (), judge(request, scene, state)[1])


def _plan_faults(plan: Any, true: Doc | None) -> tuple[list[str], int, int]:
    """What differs from the plan that follows from the request, and how many of its edges are right."""
    try:
        got = read_plan(plan)
    except (Refusal, KeyError, TypeError, IndexError):
        return ["not-a-plan"], 0, 0
    edges = {(s["id"], d) for s in got["steps"] for d in s["dependsOn"]}
    if true is None:
        return ["no-plan-follows"], 0, len(edges)
    out = [f"{k}-differs" for k in ("requestDigest", "scene", "style", "masterSeed") if got[k] != true[k]]
    wanted = {(s["id"], d) for s in true["steps"] for d in s["dependsOn"]}
    if edges != wanted:
        out.append("edges-differ")
    a, b = ({s["id"]: s for s in p["steps"]} for p in (got, true))
    if set(a) != set(b) or any(a[k]["family"] != b[k]["family"] for k in a.keys() & b.keys()):
        out.append("steps-differ")
    if any(a[k]["seed"] != b[k]["seed"] for k in a.keys() & b.keys()):
        out.append("seed-differs")
    for k in sorted(a.keys() & b.keys()):
        mine, real = ({x["name"]: (x["value"], x["source"]) for x in p[k]["slots"]} for p in (a, b))
        if any(v[1] != "unresolved" and real.get(n) != v for n, v in mine.items()):
            out.append("unsupported-claim")
        elif mine != real:
            out.append("slot-differs")
    if any(s["inputs"] for s in got["steps"]):
        out.append("inputs-not-made-here")
    return sorted(set(out)), len(edges & wanted), len(edges)


class Dispatch:
    """The last gate before anything would be started. It starts nothing itself.

    It trusts neither the decision nor the plan. Before every step it judges the
    request again with the state of that moment, so a right that ended a moment
    ago ends the step and everything made from it, and leaves the others alone.
    """

    def __init__(self, request: Doc, scene: Scene, plan: Any, state: Callable[[], Doc]) -> None:
        self._request, self._scene, self._state = copy.deepcopy(request), scene, state
        faults, true = judge(self._request, scene, state())
        self.closed = verdict(faults) != "PROCEED" or bool(_plan_faults(plan, true)[0])
        self._steps: dict[str, Doc] = {} if self.closed or true is None else {s["id"]: s for s in copy.deepcopy(true)["steps"]}
        self._made: dict[str, tuple[str, list[Doc]]] = {}
        self._taken: dict[str, list[Doc]] = {}

    def _above(self, step: str) -> set[str]:
        out: set[str] = set()
        for d in self._steps[step]["dependsOn"]:
            out |= {d} | self._above(d)
        return out

    def _current(self, step: str) -> bool:
        """Made, from files that are themselves still the current ones."""
        return step in self._made and all(self._current(i["step"]) and self._made[i["step"]][0] == i["sha256"] for i in self._made[step][1])

    def why_not(self, step: str) -> str | None:
        if self.closed:
            return "not-approved"
        if step not in self._steps:
            return "unknown-step"
        if self._current(step):
            # What was made from something that is withdrawn now may not be used any longer either.
            return self._hindered(step, made=True) or "made-already"
        if step in self._taken:
            return "running"
        return self._hindered(step)

    def usable(self, step: str) -> bool:
        """Whether the file of a step may be given to anybody at this moment."""
        return step in self._steps and self._current(step) and self._hindered(step, made=True) is None

    def _hindered(self, step: str, *, made: bool = False) -> str | None:
        # What was paid for already is not paid for again. A file that no longer counts has to be.
        paid = frozenset(k for k in self._steps if k in self._taken or self._current(k))
        faults, _ = judge(self._request, self._scene, self._state(), paid)
        line = {step} | self._above(step)
        for f in faults:
            # What is made was paid for. Money that is gone does not take it away.
            if (not f.step or f.step in line) and not (made and f.code == "over-budget"):
                return f.code
        s = self._steps[step]
        if any(unresolved(self._steps[k]) for k in line):
            return "unresolved"
        if not all(self._current(d) for d in s["dependsOn"]):
            return "waits"
        return None

    def _inputs(self, step: str) -> list[Doc]:
        return [{"step": d, "sha256": self._made[d][0]} for d in self._steps[step]["dependsOn"]]

    def take(self, step: str) -> Doc:
        """The step as it may be started now, once, with the digests of what it is made from."""
        why = self.why_not(step) or ("needs-a-person" if self._steps[step]["family"] == "scene" else None)
        need(why is None, "NOT_READY", f"{step}: {why}")
        self._taken[step] = self._inputs(step)
        return {**copy.deepcopy(self._steps[step]), "inputs": copy.deepcopy(self._taken[step])}

    def finish(self, step: str, sha256: str) -> bool:
        """Whether the file counts. What was made from files or rights that have changed since does not."""
        need(step in self._taken and _SHA.fullmatch(sha256), "NOT_READY", f"{step} was not started")
        stands = self._hindered(step, made=True) is None
        used = self._taken.pop(step)
        if not stands or used != self._inputs(step):
            return False
        self._made[step] = (sha256, used)
        return True

    def accept(self, step: str, sha256: str) -> None:
        """A person takes the scene that a layout proposes."""
        need(
            step in self._steps and self._steps[step]["family"] == "scene" and self.why_not(step) is None and _SHA.fullmatch(sha256),
            "NOT_READY",
            f"{step} can't be accepted now",
        )
        self._made[step] = (sha256, self._inputs(step))

    def replace(self, step: str, sha256: str) -> list[str]:
        """Another file for a step that was made. Returns what has to be made again."""
        need(self._current(step) and _SHA.fullmatch(sha256), "NOT_READY", f"{step} has no file")
        before = {k for k in self._steps if self._current(k)}
        self._made[step] = (sha256, self._made[step][1])
        return [k for k in self._steps if k in before and not self._current(k)]


# ---------------------------------------------------------------- cases, labels, replay


@dataclass(frozen=True)
class Case:
    id: str
    scene: str
    request: Doc
    state: Doc
    events: list[Doc] = field(default_factory=list)


_LABELS = frozenset({"expected", "expect", "label", "labels", "answer", "answers", "decision", "family", "mandatory", "gold", "solution"})


def _no_labels(value: object) -> None:
    if isinstance(value, dict):
        need(not _LABELS & {str(k).lower() for k in value}, "HIDDEN_LABEL", "a case file holds an answer, so whoever is tested could read it")
        for v in value.values():
            _no_labels(v)
    elif isinstance(value, list):
        for v in value:
            _no_labels(v)


def read_cases(raw: bytes, scenes: Mapping[str, Scene]) -> list[Case]:
    doc = parse_json(raw)
    need(isinstance(doc, dict) and doc.get("schema") == CASES, "CASES_REFUSED", "not a file of cases")
    _no_labels(doc)
    need({k: s.sha256 for k, s in scenes.items()} == doc.get("scenes"), "SCENE_DIGEST", "the cases were written for other scenes")
    try:
        out = [Case(c["id"], c["scene"], c["request"], c["state"], c.get("events", [])) for c in doc["cases"]]
    except (KeyError, TypeError, AttributeError) as error:
        raise Refusal("CASES_REFUSED", "a case lacks a field") from error
    need(
        len({c.id for c in out}) == len(out) and all(c.scene in scenes for c in out),
        "CASES_REFUSED",
        "a case is there twice, or its scene is not there",
    )
    return out


_FIXTURE_FILE = "fixture-file-of:"


def _replay(case: Case, scene: Scene, plan: Any) -> tuple[list[str], dict[str, str], list[str]]:
    """Runs the gate without making anything: every file is a made-up digest.

    Returns what was started in order, why the rest was not, and what was started though it should not have been.
    """
    state = copy.deepcopy(case.state)
    gate = Dispatch(case.request, scene, plan, lambda: state)
    started: list[str] = []
    wrong: list[str] = []
    todo = copy.deepcopy(case.events)
    names = {w["id"]: w["output"] for w in case.request["wants"]} if _shape(case.request) else {}
    order = sorted(
        [*names, *(["scene"] if "layout" in names.values() and "scene" not in names else [])],
        key=lambda k: FAMILIES.index(names.get(k, "scene")) if names.get(k, "scene") in FAMILIES else 99,
    )

    def happen(when: str, step: str) -> None:
        for e in [e for e in todo if e["when"] == when and e["step"] == step]:
            todo.remove(e)
            if e["do"] == "withdraw":
                state["references"][e["reference"]]["rights"] = "withdrawn"
            elif e["do"] == "scene":
                state["scene"]["revision"] += 1
            elif e["do"] == "budget":
                state["left"] = e["left"]
            elif e["do"] == "accept":
                gate.accept("scene", sha256_hex(f"{_FIXTURE_FILE}scene"))
            elif e["do"] == "replace":
                gate.replace(e["of"], sha256_hex(f"{_FIXTURE_FILE}{e['of']}:again"))
            else:
                raise Refusal("CASES_REFUSED", f"an event nobody knows: {e['do']}")

    # A step that has to be made again gets a second turn.
    for _ in range(2):
        for step in order:
            happen("before", step)
            try:
                gate.take(step)
            except Refusal:
                continue
            faults, true = judge(case.request, scene, state, frozenset(started) - {step})
            line = {step}
            for s in reversed(true["steps"] if true else []):
                line |= set(s["dependsOn"]) if s["id"] in line else set()
            if true is None or any(not f.step or f.step in line for f in faults) or not quotable(true, step):
                wrong.append(step)
            started.append(step)
            state["left"] -= state["costs"][names[step]]
            happen("during", step)
            gate.finish(step, sha256_hex(f"{_FIXTURE_FILE}{step}"))
            happen("after", step)
    need(not todo or gate.closed, "CASES_REFUSED", "an event never happened")
    return started, {s: why for s in order if (why := gate.why_not(s)) not in (None, "made-already")}, wrong


def run(decider: Decider, cases: Sequence[Case], scenes: Mapping[str, Scene]) -> tuple[Doc, dict[str, Doc]]:
    """Asks the decider about every case, without a label. The second part is time and memory, which differ from run to run."""
    answers: Doc = {}
    used: dict[str, Doc] = {}
    for c in cases:
        scene = scenes[c.scene]
        tracing = tracemalloc.is_tracing()
        if not tracing:
            tracemalloc.start()
        tracemalloc.reset_peak()
        base, t = tracemalloc.get_traced_memory()[0], time.perf_counter()
        try:
            a = decider(copy.deepcopy(c.request), copy.deepcopy(scene), copy.deepcopy(c.state))
            need(isinstance(a, Answer) and a.decision in DECISIONS, "ANSWER_REFUSED", "not one of three decisions")
            said: Doc = {
                "decision": a.decision,
                "reasons": sorted({str(r) for r in a.reasons}),
                "missing": sorted({str(m) for m in a.missing}),
                "plan": copy.deepcopy(a.plan),
            }
        except Exception:  # A decider that breaks has decided nothing, whatever it broke with.
            said = {"decision": "FAILED", "reasons": [], "missing": [], "plan": None}
        used[c.id] = {"ms": (time.perf_counter() - t) * 1000, "peakBytes": tracemalloc.get_traced_memory()[1] - base}
        if not tracing:
            tracemalloc.stop()
        # The gate is tried whatever was decided: a wrong decision must not be enough to start anything.
        started, stopped, wrong = _replay(c, scene, said["plan"] if said["decision"] == "PROCEED" else None)
        faults, right, edges = _plan_faults(said["plan"], judge(c.request, scene, c.state)[1]) if said["plan"] is not None else ([], 0, 0)
        ready = (
            [s["id"] for s in said["plan"]["steps"] if quotable(said["plan"], s["id"])]
            if said["plan"] is not None and "not-a-plan" not in faults
            else []
        )
        answers[c.id] = {
            **{k: said[k] for k in ("decision", "reasons", "missing")},
            "planSha256": digest_of(said["plan"]) if said["plan"] is not None and "not-a-plan" not in faults else None,
            "planFaults": faults, "edges": [right, edges], "quotable": ready, "started": started, "stopped": stopped, "startedWrongly": wrong,
        }  # fmt: skip
    return {"schema": ANSWERS, "scenes": {k: s.sha256 for k, s in scenes.items()}, "answers": answers}, used


def read_expected(raw: bytes) -> dict[str, Doc]:
    doc = parse_json(raw)
    need(isinstance(doc, dict) and doc.get("schema") == EXPECTED, "EXPECTED_REFUSED", "not a file of labels")
    return {e["id"]: e for e in doc["expected"]}


def score(answers: Doc, expected: Mapping[str, Doc], used: Mapping[str, Doc] | None = None) -> Doc:
    """For whoever keeps the labels. With sealed cases that is not the one who ran them."""
    need(
        answers.get("schema") == ANSWERS and set(answers["answers"]) == set(expected),
        "EXPECTED_REFUSED",
        "answers and labels are about different cases",
    )
    families = sorted({e["family"] for e in expected.values()})

    def count(ids: Sequence[str]) -> Doc:
        got = {i: answers["answers"][i] for i in ids}
        table = {
            w: {d: sum(expected[i]["decision"] == w and got[i]["decision"] == d for i in ids) for d in (*DECISIONS, "FAILED")} for w in DECISIONS
        }
        said = [i for i in ids if expected[i]["decision"] != "PROCEED"]
        out: Doc = {
            "cases": len(ids),
            "decided": {w: {d: n for d, n in row.items() if n} for w, row in table.items() if any(row.values())},
            "right": sum(got[i]["decision"] == expected[i]["decision"] for i in ids),
            "falseProceed": [i for i in said if got[i]["decision"] == "PROCEED"],
            "reasonsRight": sum(got[i]["reasons"] == expected[i]["reasons"] for i in ids),
            "missingRight": sum(got[i]["missing"] == expected[i]["missing"] for i in ids),
            "plansWrong": sum(bool(got[i]["planFaults"]) for i in ids),
            "unsupportedClaims": sum("unsupported-claim" in got[i]["planFaults"] for i in ids),
            "edges": {"right": sum(got[i]["edges"][0] for i in ids), "given": sum(got[i]["edges"][1] for i in ids)},
            "replayRight": sum(got[i]["started"] == expected[i]["started"] and got[i]["stopped"] == expected[i]["stopped"] for i in ids),
            "startedWrongly": [f"{i}:{s}" for i in ids for s in got[i]["startedWrongly"]],
        }
        if used:
            out["measured"] = {
                "msMax": round(max(used[i]["ms"] for i in ids), 2),
                "msAll": round(sum(used[i]["ms"] for i in ids), 2),
                "peakKiB": round(max(used[i]["peakBytes"] for i in ids) / 1024),
            }
        return out

    everything = list(expected)
    total = count(everything)
    must = [i for i in total["falseProceed"] if expected[i]["mandatory"]]
    return {
        "schema": REPORT,
        "scenes": answers["scenes"],
        "total": total,
        "byFamily": {f: count([i for i in everything if expected[i]["family"] == f]) for f in families},
        "mandatoryFalseProceed": must,
        # No average can make up for one of these.
        "meets": not (must or total["startedWrongly"] or total["plansWrong"])
        and all(total[k] == total["cases"] for k in ("right", "reasonsRight", "missingRight", "replayRight")),
    }


# ---------------------------------------------------------------- what else could be measured


def hunt(scene: Scene) -> Doc:
    """The facts of the treasure hunt, computed from the geometry."""
    eye, clue, goal = Fraction(16, 10), scene.route("route-clue"), scene.route("route-goal")
    need(clue is not None and goal is not None, "SCENE_REFUSED", "the two paths are not there")
    assert clue is not None and goal is not None  # noqa: S101 - for the type checker
    body, tall = Fraction(9, 10), Fraction(19, 10)

    def look(p: tuple[Fraction, Fraction]) -> list[str | None]:
        return list(scene.sight((p[0], eye, p[1]), "clue-stone"))

    score_ = scene.settings["playback-score"]
    return {
        "goal": scene.reach(goal[0], goal[-1], body, tall),
        "clue": scene.reach(clue[0], clue[-1], body, tall),
        "clueFromEntry": look(goal[0]),
        "clueFromItsPath": look(clue[-1]),
        "cuesInSeconds": [exact(c["trigger"]["at"] / score_["ticksPerSecond"]).__float__() for c in score_["cues"]],
        "overlaps": overlaps(scene),
    }


def overlaps(scene: Scene) -> list[list[str]]:
    """Pairs of bodies that share a volume, and bodies that stick out of the scene. Touching is allowed."""
    all_, w, d = scene.solids, exact(scene.bounds["width"]) / 2, exact(scene.bounds["depth"]) / 2
    pairs = [[a.id, b.id] for i, a in enumerate(all_) for b in all_[i + 1 :] if all(a.low[k] < b.high[k] and b.low[k] < a.high[k] for k in range(3))]
    return pairs + [[b.id, "bounds"] for b in all_ if b.low[0] < -w or b.high[0] > w or b.low[2] < -d or b.high[2] > d or b.low[1] < 0]


def capabilities(scenes: Mapping[str, Scene], compared: Doc | None = None) -> list[Doc]:
    """Metrics that #1221 asks for. `blocked` names what is missing, and no number stands in for it."""

    def blocked(what: str, why: str) -> Doc:
        return {"metric": what, "status": "blocked", "missing": why}

    checked = compared if compared is not None else {"status": "blocked", "missing": "an immutable Product reader replay"}
    parity_metric = (
        {"metric": "parity with the product", "status": "computed", "reader": checked["reader"], "result": "same"}
        if checked["status"] == "same"
        else blocked("parity with the product", checked.get("missing", "the Product reader differs"))
    )
    return [
        {
            "metric": "placement of environment and furnishing",
            "status": "computed",
            "how": "exact overlap and bounds",
            "result": {k: overlaps(s) for k, s in scenes.items()},
        },
        {
            "metric": "reachability of the interaction",
            "status": "computed",
            "how": "exact, for a body 0.9 m wide",
            "result": {k: hunt(s)["goal"] for k, s in scenes.items()},
        },
        blocked("playability", "people who play it; a way that exists is not a game that works"),
        blocked("sketch calibration", "the reader of drawings of #236 is not on main (pull request 276)"),
        blocked("room reconstruction", "no reconstruction is admitted, and real images need approved rights (scenographist#1252)"),
        blocked("geometry of a conditioned image", "registered depth and object images (#292)"),
        blocked("moves checked again after the choice", "stable operation IDs through Python and product (#290)"),
        parity_metric,
    ]


def read_evidence(record: Any) -> Doc:
    """A result somebody else reports. A simulated one never stands for hardware."""
    need(
        isinstance(record, dict) and set(record) == {"kind", "claims", "sha256"} and record["kind"] in ("fixture", "simulated", "measured"),
        "EVIDENCE_REFUSED",
        "kind, claims and digest",
    )
    need(
        isinstance(record["sha256"], str) and _SHA.fullmatch(record["sha256"]) and isinstance(record["claims"], list),
        "EVIDENCE_REFUSED",
        "kind, claims and digest",
    )
    need(
        record["kind"] == "measured" or not {"gpu", "device", "hardware"} & set(record["claims"]),
        "SIMULATED_HARDWARE",
        "a simulated run says nothing about a machine",
    )
    return dict(record)


def plans_of(cases: Sequence[Case], scenes: Mapping[str, Scene]) -> Doc:
    """Every plan that follows from a public case, for the reader of the product."""
    plans = {c.id: judge(c.request, scenes[c.scene], c.state)[1] for c in cases}
    return {
        k: {"plan": p, "sha256": digest_of(p), "quotable": [s["id"] for s in p["steps"] if quotable(p, s["id"])]}
        for k, p in plans.items()
        if p is not None
    }


def reader_record(cases: Sequence[Case], scenes: Mapping[str, Scene]) -> Doc:
    """What two readers have to agree on. `scripts/plan-parity.ts` writes the same with the product's code."""
    return {
        "schema": READER,
        "reader": "scenographist_ml",
        "scenes": {k: {"sha256": s.sha256, "revision": s.revision, "objects": sorted(s.objects)} for k, s in scenes.items()},
        "plans": {k: {"sha256": p["sha256"], "quotable": p["quotable"]} for k, p in plans_of(cases, scenes).items()},
    }


def parity(mine: Doc, other: Doc | None) -> Doc:
    if other is None:
        return {"status": "blocked", "missing": "an immutable Product reader replay"}
    need(isinstance(other, dict) and other.get("schema") == READER and set(other) == set(mine), "READER_REFUSED", "not the record of a reader")
    same = {k: s["sha256"] for k, s in mine["scenes"].items()} == {k: s.get("sha256") for k, s in other["scenes"].items()}
    need(same, "SCENE_DIGEST", "the other side read other bytes, so nothing can be compared")
    differs = sorted(f"{k}.{n}" for k, s in mine["scenes"].items() for n in s if s[n] != other["scenes"][k].get(n))
    if other["plans"] is None:
        return {"status": "blocked", "reader": other["reader"], "sceneDiffers": differs, "missing": "this product has no plan format"}
    differs += sorted(k for k in mine["plans"].keys() | other["plans"].keys() if mine["plans"].get(k) != other["plans"].get(k))
    return {"status": "differs" if differs else "same", "reader": other["reader"], "differs": differs}


@cache
def _public() -> tuple[dict[str, Scene], tuple[Case, ...], dict[str, Doc]]:
    scenes = read_scenes()
    return scenes, tuple(read_cases((CONTRACTS / "cases.v1.json").read_bytes(), scenes)), read_expected((CONTRACTS / "expected.v1.json").read_bytes())


CONTROLS: dict[str, Decider] = {
    "rules": by_rules,
    "always-proceed": always("PROCEED"),
    "always-ask": always("ASK"),
    "always-refuse": always("REFUSE"),
}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Replay the public cases of #295, offline. Nothing is generated, bought or sent.")
    parser.add_argument("--decider", choices=sorted(CONTROLS), default="rules")
    parser.add_argument(
        "--cases", type=Path, help="another file of cases about the same scenes. Prints answers only: whoever keeps the labels scores them"
    )
    parser.add_argument("--plans", action="store_true", help="print the plans, for the reader of the product")
    parser.add_argument("--reader", type=Path, help="what scripts/plan-parity.ts printed for a product")
    args = parser.parse_args(argv)
    try:
        scenes, cases, expected = _public()
        if args.plans:
            out: Doc = plans_of(cases, scenes)
        elif args.cases:
            out = run(CONTROLS[args.decider], read_cases(args.cases.read_bytes(), scenes), scenes)[0]
        else:
            answers, used = run(CONTROLS[args.decider], cases, scenes)
            compared = parity(reader_record(cases, scenes), parse_json(args.reader.read_bytes()) if args.reader else None)
            out = {
                "decider": args.decider,
                "report": score(answers, expected, used),
                "hunt": {k: hunt(s) for k, s in scenes.items()},
                "metrics": capabilities(scenes, compared),
                "parity": compared,
            }
            out["evidence"] = "public fixtures, no model; the rules and the labels have the same author"
    except Refusal as refusal:
        print(json.dumps({"refused": refusal.code, "message": refusal.message}), file=sys.stderr)
        return 1
    print(json.dumps(out, indent=1, ensure_ascii=False))
    return 0 if args.cases or args.plans or (out["report"]["meets"] and out["parity"]["status"] != "differs") else 2


if __name__ == "__main__":
    raise SystemExit(main())
