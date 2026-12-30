"""A set of claims about where, when and under which scenario something is. Each claim is one number on one named axis.

The set is a disposable reading of one Experience Graph (`docs/experience-graph.md`). It names entities of that graph and holds no
scene. Every key is known: one that is missing or new is refused.
"""

from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, replace
from fractions import Fraction
from itertools import pairwise
from typing import Any, Literal, get_args

from ...canonical import Json, digest_of
from ...errors import Refusal, need
from .number import WHOLE, convert, kept_in, number, written

SCHEMA = "scenographist-model.dimensions/v1"
GRAPH_CONTRACT = "scenographist-model.experience-graph/v1"
MAX_ITEMS, MAX_DEPTH, MAX_TEXT = 100_000, 16, 300

type FrameKind = Literal["world", "object", "plan", "section", "page", "image", "route", "sequence"]
type FrameStatus = Literal["known", "unknown", "withheld"]
type ClaimStatus = Literal["known", "assumed", "unknown", "disputed", "withheld"]
type Basis = Literal["stated", "measured", "estimated", "assumed"]
type Evidence = Literal["stored", "derived", "external"]
type Spread = Literal["exact", "within", "deviation", "unknown"]

FRAME_KINDS: dict[str, tuple[int, str]] = {
    "world": (3, "m"), "object": (3, "m"), "plan": (2, "m"), "section": (2, "m"), "page": (2, "m"), "image": (2, "px"),
    "route": (1, "m"), "sequence": (1, "step"),
}  # fmt: skip
#: What can be measured without being a place.
MEASURES = {"length": "m", "width": "m", "height": "m", "depth": "m", "area": "m2", "angle": "deg", "duration": "s", "count": "count", "pixels": "px"}
#: Known by name, so that nobody takes them for a place. Their values belong to a system with its own permissions.
ELSEWHERE = {
    "bim.cost": "a cost belongs to a separate, permitted estimate",
    "bim.schedule": "a building schedule belongs to a separate plan of work",
    "asset.quality": "the quality of a file is no dimension",
}
#: Held under their own name, and never part of a place in the experience.
APART = ("effects.sensory", "math.coordinate")
SPACES = ("space", "time", "experience.variant", "measure", *APART)


@dataclass(frozen=True, slots=True)
class Source:
    record: str
    id: str
    digest: str
    pointer: str


@dataclass(frozen=True, slots=True)
class Step:
    """From a frame to its parent: turn by quarter turns or mirror, then scale, then move. Nothing in between is exact."""

    scale: Fraction
    #: For each own axis, the parent's axis and +1 or -1.
    axes: Mapping[str, tuple[str, int]]
    #: Where the frame's zero is, on every axis of the parent.
    origin: Mapping[str, Fraction]


@dataclass(frozen=True, slots=True)
class Frame:
    id: str
    kind: FrameKind
    axes: tuple[str, ...]
    parent: str | None
    step: Step | None
    status: FrameStatus
    sources: tuple[Source, ...]

    @property
    def unit(self) -> str:
        return FRAME_KINDS[self.kind][1]


@dataclass(frozen=True, slots=True)
class Clock:
    id: str
    unit: str
    #: None for a clock that counts seconds.
    per_second: Fraction | None
    #: The graph entity whose happening starts this clock, or None for the clock of the score.
    event: str | None


@dataclass(frozen=True, slots=True)
class Variant:
    """One scenario variable. Between two choices there is no distance."""

    id: str
    name: str
    choices: tuple[str, ...]
    #: Unit, least and most, for a variable that is a number.
    bounds: tuple[str, Fraction, Fraction] | None
    status: FrameStatus
    sources: tuple[Source, ...]


@dataclass(frozen=True, slots=True)
class Claim:
    id: str
    graph_ref: str
    #: The frame, clock or variant that the axis belongs to.
    frame: str | None
    space: str
    axis: str
    status: ClaimStatus
    value: Fraction | str | None
    unit: str | None
    authored: tuple[Fraction, str] | None
    #: For a dispute: each value with the place of its source in `sources`.
    readings: tuple[tuple[Fraction | str, int], ...]
    #: Clock, first moment, and the moment it ends, which is not part of it.
    valid: tuple[str, Fraction, Fraction | None] | None
    spread: Spread
    #: In the unit of the value.
    spread_value: Fraction | None
    basis: Basis | None
    evidence: Evidence | None
    #: How it was worked out. Only for `derived`.
    method: str | None
    sources: tuple[Source, ...]


@dataclass(frozen=True, slots=True)
class Dimensions:
    graph: str
    project: str
    scene: str
    revision: int
    take: str | None
    #: Digest of the decision about rights that all of this was read under.
    policy: str
    frames: Mapping[str, Frame]
    clocks: Mapping[str, Clock]
    variants: Mapping[str, Variant]
    claims: Mapping[str, Claim]

    def digest(self) -> str:
        return digest_of(to_json(self))


# ------------------------------------------------------------------ reading


def _closed(v: object, keys: str, what: str) -> dict[str, Any]:
    need(isinstance(v, dict) and set(v) == set(keys.split()), "SHAPE_REFUSED", f"{what} needs exactly: {keys}")
    assert isinstance(v, dict)  # noqa: S101  for the type checker; `need` has refused everything else
    return v


def _list(v: object, what: str, most: int = MAX_ITEMS) -> list[Any]:
    need(isinstance(v, list) and len(v) <= most, "SHAPE_REFUSED", f"{what} is not a list of at most {most}")
    assert isinstance(v, list)  # noqa: S101
    return v


def _text(v: object, what: str) -> str:
    need(isinstance(v, str) and 0 < len(v) <= MAX_TEXT and v == v.strip() and v.isprintable(), "SHAPE_REFUSED", f"{what} is not a short text")
    return str(v)


def _maybe(v: object, what: str) -> str | None:
    return None if v is None else _text(v, what)


def _hex(v: object, what: str) -> str:
    need(isinstance(v, str) and len(v) == 64 and set(v) <= set("0123456789abcdef"), "SHAPE_REFUSED", f"{what} is not a digest")
    return str(v)


def _one[T: str](v: object, options: object, what: str) -> T:  # type: ignore[type-var]
    known = get_args(options.__value__) if hasattr(options, "__value__") else tuple(options)  # type: ignore[arg-type]
    need(isinstance(v, str) and v in known, "SHAPE_REFUSED", f"{what} is not one of {', '.join(known)}")
    return v  # type: ignore[return-value]


def _sources(v: object) -> tuple[Source, ...]:
    out = []
    for x in _list(v, "sources", 64):
        s = _closed(x, "record id digest pointer", "a source")
        need(isinstance(s["pointer"], str) and (s["pointer"] == "" or s["pointer"].startswith("/")), "SHAPE_REFUSED", "a pointer starts with /")
        out.append(Source(_text(s["record"], "a record"), _text(s["id"], "a record"), _hex(s["digest"], "a record's digest"), s["pointer"]))
    need(len(set(out)) == len(out), "SHAPE_REFUSED", "a source is named twice")
    return tuple(out)


def _frame(v: object) -> Frame:
    f = _closed(v, "id kind axes parent toParent status sources", "a frame")
    kind: FrameKind = _one(f["kind"], FrameKind, "a frame's kind")
    axes = tuple(_text(a, "an axis") for a in _list(f["axes"], "axes", 3))
    need(len(axes) == FRAME_KINDS[kind][0] == len(set(axes)), "FRAME_REFUSED", f"a {kind} has {FRAME_KINDS[kind][0]} axes")
    need(kind != "world" or (axes == ("x", "y", "z") and f["parent"] is None), "FRAME_REFUSED", "the world has x, y and z, and lies in nothing")
    status: FrameStatus = _one(f["status"], FrameStatus, "a frame's status")
    parent = _maybe(f["parent"], "a parent")
    need(parent is None or kind not in ("route", "sequence"), "FRAME_REFUSED", "a route or an order is not a flat part of space")
    # A frame that lies in nothing has nothing to be unknown about.
    need((f["toParent"] is not None) == (parent is not None and status == "known"), "FRAME_REFUSED", "a step to the parent only where it is known")
    need(parent is not None or status == "known", "FRAME_REFUSED", "a step to the parent only where it is known")
    step = None
    if f["toParent"] is not None:
        s = _closed(f["toParent"], "scale axes origin", "a step to a parent")
        need(
            isinstance(s["axes"], dict) and isinstance(s["origin"], dict) and set(s["axes"]) == set(axes),
            "FRAME_REFUSED",
            "a step names every own axis",
        )
        to = {}
        for own, there in s["axes"].items():
            need(isinstance(there, str) and there[:1] in ("+", "-") and len(there) > 1, "FRAME_REFUSED", "an axis is written +x or -x")
            to[own] = (there[1:], 1 if there[0] == "+" else -1)
        scale = number(s["scale"])
        need(scale > 0, "SCALE_REFUSED", "a scale is more than nothing; a mirror is a sign on an axis")
        step = Step(scale, to, {_text(k, "an axis"): number(x) for k, x in s["origin"].items()})
    return Frame(_text(f["id"], "a frame"), kind, axes, parent, step, status, _sources(f["sources"]))


def _clock(v: object) -> Clock:
    c = _closed(v, "id unit perSecond event", "a clock")
    unit: str = _one(c["unit"], ("tick", "sample", "s"), "a clock's unit")
    need((c["perSecond"] is None) == (unit == "s"), "RATE_REFUSED", "ticks and samples need a rate, and seconds have none")
    rate = None if c["perSecond"] is None else number(c["perSecond"])
    need(rate is None or rate > 0, "RATE_REFUSED", "a clock has to run forward")
    return Clock(_text(c["id"], "a clock"), unit, rate, _maybe(c["event"], "an event"))


def _variant(v: object) -> Variant:
    x = _closed(v, "id name choices bounds status sources", "a variant")
    status: FrameStatus = _one(x["status"], FrameStatus, "a variant's status")
    choices, bounds = tuple(_text(c, "a choice") for c in _list(x["choices"], "choices", 100)), None
    if x["bounds"] is not None:
        b = _closed(x["bounds"], "unit least most", "bounds")
        unit = _text(b["unit"], "a unit")
        need(kept_in(unit) == unit, "UNIT_MISMATCH", "bounds are written in the unit that values are kept in")
        bounds = (unit, number(b["least"]), number(b["most"]))
        need(bounds[1] < bounds[2], "VARIANT_REFUSED", "bounds that hold nothing")
    known = (len(set(choices)) == len(choices) >= 2 or bool(bounds and not choices)) and not (choices and bounds)
    need(
        known if status == "known" else not choices and bounds is None,
        "VARIANT_REFUSED",
        "at least two choices, or bounds, and only where they are known",
    )
    return Variant(_text(x["id"], "a variant"), _text(x["name"], "a variant"), choices, bounds, status, _sources(x["sources"]))


def _claim(v: object, d: Dimensions) -> Claim:
    c = _closed(
        v,
        "id graphRef revision takeId frameId axis status value unit authored readings valid uncertainty basis evidence method sources rights",
        "a claim",
    )
    need(
        c["revision"] == d.revision and type(c["revision"]) is int and c["takeId"] == d.take,
        "WRONG_REVISION",
        "a claim about another revision or take",
    )
    ref = _text(c["graphRef"], "a graph reference")
    need(ref.startswith(f"{d.project}/{d.scene}#") and ":" in ref, "WRONG_SCENE", "a claim about something in another scene")
    axis = _closed(c["axis"], "namespace name", "an axis")
    space = _text(axis["namespace"], "a namespace")
    if space in ELSEWHERE:
        raise Refusal("NOT_A_COORDINATE", ELSEWHERE[space])
    need(space in SPACES, "NAMESPACE_UNKNOWN", "not a namespace of this contract")
    name, status, frame = _text(axis["name"], "an axis"), c["status"], _maybe(c["frameId"], "a frame")
    _one(status, ClaimStatus, "a claim's status")
    want, variant = _unit_of(d, space, name, frame)
    need(c["unit"] == want, "UNIT_MISMATCH", f"values on this axis are kept in {want}")

    def one(x: object) -> Fraction | str:
        if variant is not None and variant.bounds is None:
            need(x in variant.choices, "VARIANT_UNKNOWN", "not a choice of this variable")
            return str(x)
        got = number(x)
        need(want not in WHOLE or got.denominator == 1, "NOT_WHOLE", f"a {want} can't be divided")
        need(space != "time" or got >= 0, "TIME_REFUSED", "before the clock starts")
        need(space != "measure" or got >= 0 or name == "angle", "MEASURE_REFUSED", "less than nothing")
        if variant is not None and variant.bounds is not None:
            need(variant.bounds[1] <= got <= variant.bounds[2], "VARIANT_UNKNOWN", "outside the bounds of this variable")
        return got

    sources, rights = _sources(c["sources"]), _closed(c["rights"], "status policy", "rights")
    need(rights["policy"] == d.policy, "RIGHTS_STALE", "read under another decision about rights than the rest")
    granted = _one(rights["status"], ("granted", "denied", "revoked", "expired", "unknown"), "rights") == "granted"  # type: ignore[var-annotated]
    need(granted or status == "withheld", "RIGHTS_REFUSED", "without a permission only the place of a fact may be shown")
    value = None if c["value"] is None else one(c["value"])
    need((value is not None) == (status in ("known", "assumed")), "STATUS_REFUSED", f"a value does not go with {status}")
    readings = []
    for x in _list(c["readings"], "readings", 64):
        r = _closed(x, "value source", "a reading")
        need(type(r["source"]) is int and 0 <= r["source"] < len(sources), "STATUS_REFUSED", "a reading without its source")
        readings.append((one(r["value"]), r["source"]))
    split = len({x for x, _ in readings}) >= 2 and len({s for _, s in readings}) == len(readings)
    need(split if status == "disputed" else not readings, "STATUS_REFUSED", "a dispute needs two values from two sources, and nothing else has them")
    authored = None
    if c["authored"] is not None:
        a = _closed(c["authored"], "value unit", "an authored value")
        authored = (number(a["value"]), _text(a["unit"], "a unit"))
        need(isinstance(value, Fraction) and want is not None, "STATUS_REFUSED", "words in a unit for something that is no number")
        need(convert(authored[0], authored[1], str(want)) == value, "AUTHORED_DIFFERS", "the value is not what was written")
    u = _closed(c["uncertainty"], "kind value", "an uncertainty")
    spread: Spread = _one(u["kind"], Spread, "an uncertainty")
    by = None if u["value"] is None else number(u["value"])
    need(
        (by is not None) == (spread in ("within", "deviation")) and (by is None or by > 0),
        "SPREAD_REFUSED",
        "how far, for `within` and `deviation` only",
    )
    need(by is None or isinstance(value, Fraction), "SPREAD_REFUSED", "nothing here has a distance")
    basis: Basis | None = None if c["basis"] is None else _one(c["basis"], Basis, "a basis")
    evidence: Evidence | None = None if c["evidence"] is None else _one(c["evidence"], Evidence, "evidence")
    method = _maybe(c["method"], "a method")
    if status in ("unknown", "withheld"):
        need(basis is None and evidence is None and spread == "unknown", "STATUS_REFUSED", f"{status}, and yet something is said about the value")
    else:
        need((basis == "assumed") == (status == "assumed") and basis and evidence, "STATUS_REFUSED", "what is assumed has to say so in both places")
        need(sources or status == "assumed", "SOURCE_MISSING", "nothing is known without a source")
        need(
            spread != "exact" or (basis != "estimated" and (basis != "measured" or want in WHOLE)),
            "SPREAD_REFUSED",
            "an estimate or a measurement is not exact",
        )
    need((method is not None) == (evidence == "derived"), "METHOD_MISSING", "a derived value names its method, and no other does")
    valid = None
    if c["valid"] is not None:
        t = _closed(c["valid"], "clockId from to", "a time of validity")
        on = _text(t["clockId"], "a clock")
        need(on in d.clocks, "CLOCK_UNKNOWN", "valid on a clock that is not here")
        begin, end = number(t["from"]), None if t["to"] is None else number(t["to"])
        whole = begin.denominator == 1 and (end is None or end.denominator == 1)
        need(whole or d.clocks[on].unit == "s", "NOT_WHOLE", "a tick can't be divided")
        need(begin >= 0 and (end is None or end > begin), "TIME_REFUSED", "it ends before it begins")
        valid = (on, begin, end)
    if status == "withheld":
        need(not sources and valid is None, "WITHHELD_LEAKS", "a withheld fact may not say where it comes from or when it holds")
    return Claim(
        _text(c["id"], "a claim"), ref, frame, space, name, status, value, want, authored, tuple(readings), valid, spread, by, basis, evidence,
        method, sources,
    )  # fmt: skip


def _unit_of(d: Dimensions, space: str, name: str, frame: str | None) -> tuple[str | None, Variant | None]:
    if space == "space":
        need(frame in d.frames, "FRAME_UNKNOWN", "a place in a frame that is not here")
        f = d.frames[str(frame)]
        need(name in f.axes, "AXIS_UNKNOWN", f"{f.id} has no such axis")
        return f.unit, None
    if space == "time":
        need(frame in d.clocks, "CLOCK_UNKNOWN", "a time on a clock that is not here")
        clock = d.clocks[str(frame)]
        need(
            name == ("clock" if clock.event is None else "event"),
            "AXIS_UNKNOWN",
            "`clock` for a time of the score, `event` for a time since something happened",
        )
        return clock.unit, None
    if space == "experience.variant":
        need(frame in d.variants, "VARIANT_UNKNOWN", "a scenario variable that is not here")
        v = d.variants[str(frame)]
        need(name == v.name, "AXIS_UNKNOWN", "another name than the variable has")
        return (v.bounds[0] if v.bounds else None), v
    need(frame is None, "FRAME_REFUSED", "only a place, a time or a scenario lies in a frame")
    if space == "measure":
        need(name in MEASURES, "AXIS_UNKNOWN", "not something this contract measures")
        return MEASURES[name], None
    return "one", None


def _by_id[T: (Frame, Clock, Variant, Claim)](items: Sequence[T]) -> dict[str, T]:
    out = {x.id: x for x in items}
    need(len(out) == len(items), "ID_TWICE", "one id stands for two things")
    return out


def _nested(frames: Mapping[str, Frame]) -> None:
    for f in frames.values():
        seen, at = {f.id}, f
        while at.parent is not None:
            need(at.parent in frames, "FRAME_UNKNOWN", "a parent that is not here")
            above = frames[at.parent]
            if at.step is not None:
                to = [a for a, _ in at.step.axes.values()]
                need(set(to) <= set(above.axes) and len(set(to)) == len(to), "FRAME_REFUSED", "two axes on one, or on none, of the parent")
                need(set(at.step.origin) == set(above.axes), "FRAME_REFUSED", "the origin is given on every axis of the parent")
            at = above
            need(at.id not in seen and len(seen) < MAX_DEPTH, "FRAME_CYCLE", "frames inside each other without end")
            seen.add(at.id)


def _agree(d: Dimensions) -> None:
    """One axis of one thing has one value at a time. Two of them are a dispute, and have to say so."""
    held: dict[tuple[object, ...], list[Claim]] = {}
    for c in d.claims.values():
        # A withheld one says nothing about when it holds, so it can't be compared.
        if c.space != "experience.variant" and c.status != "withheld":
            held.setdefault((c.graph_ref, c.frame, c.space, c.axis), []).append(c)
    for same in held.values():
        if len(same) > 1:
            times = [c.valid for c in same if c.valid]
            need(len(times) == len(same) and len({t[0] for t in times}) == 1, "CLAIMED_TWICE", "two claims for one axis, without a time for each")
            for a, b in pairwise(sorted(times, key=lambda t: t[1])):
                need(a[2] is not None and a[2] <= b[1], "CLAIMED_TWICE", "two claims for one axis at one time")


def read(document: object) -> Dimensions:
    """Reads a set. Everything is checked before anything is returned."""
    need(isinstance(document, dict) and document.get("schema") == SCHEMA, "SCHEMA_UNKNOWN", f"only {SCHEMA} is read here")
    v = _closed(document, "schema graph projectId sceneId revision takeId policy frames clocks variants claims", "a set")
    g = _closed(v["graph"], "contract digest", "a graph")
    need(g["contract"] == GRAPH_CONTRACT, "SCHEMA_UNKNOWN", f"only graphs of {GRAPH_CONTRACT} are read here")
    need(type(v["revision"]) is int and v["revision"] >= 0, "SHAPE_REFUSED", "a revision is a whole number")
    frames, clocks = _by_id([_frame(x) for x in _list(v["frames"], "frames")]), _by_id([_clock(x) for x in _list(v["clocks"], "clocks")])
    variants = _by_id([_variant(x) for x in _list(v["variants"], "variants")])
    need(len({*frames, *clocks, *variants}) == len(frames) + len(clocks) + len(variants), "ID_TWICE", "one id stands for two things")
    _nested(frames)
    bare = Dimensions(
        _hex(g["digest"], "a graph's digest"), _text(v["projectId"], "a project"), _text(v["sceneId"], "a scene"), v["revision"],
        _maybe(v["takeId"], "a take"), _hex(v["policy"], "a policy"), frames, clocks, variants, {},
    )  # fmt: skip
    out = replace(bare, claims=_by_id([_claim(x, bare) for x in _list(v["claims"], "claims")]))
    _agree(out)
    return out


# ------------------------------------------------------------------ writing


def _num(v: Fraction | str | None) -> str | None:
    return written(v) if isinstance(v, Fraction) else v


def _src(sources: Sequence[Source]) -> Json:
    return [{"record": s.record, "id": s.id, "digest": s.digest, "pointer": s.pointer} for s in sources]


def to_json(d: Dimensions) -> dict[str, Json]:
    """The one way to write a set, sorted by id. Reading it gives the same set."""

    def step(s: Step | None) -> Json:
        if s is None:
            return None
        axes: Json = {a: f"{'+' if sign > 0 else '-'}{to}" for a, (to, sign) in s.axes.items()}
        return {"scale": written(s.scale), "axes": axes, "origin": {a: written(x) for a, x in s.origin.items()}}

    def claim(c: Claim) -> Json:
        return {
            "id": c.id, "graphRef": c.graph_ref, "revision": d.revision, "takeId": d.take, "frameId": c.frame,
            "axis": {"namespace": c.space, "name": c.axis}, "status": c.status, "value": _num(c.value), "unit": c.unit,
            "authored": {"value": written(c.authored[0]), "unit": c.authored[1]} if c.authored else None,
            "readings": [{"value": _num(x), "source": s} for x, s in c.readings],
            "valid": {"clockId": c.valid[0], "from": written(c.valid[1]), "to": _num(c.valid[2])} if c.valid else None,
            "uncertainty": {"kind": c.spread, "value": _num(c.spread_value)}, "basis": c.basis, "evidence": c.evidence, "method": c.method,
            "sources": _src(c.sources), "rights": {"status": "unknown" if c.status == "withheld" else "granted", "policy": d.policy},
        }  # fmt: skip

    def of(items: Mapping[str, Any]) -> list[Any]:
        return [items[k] for k in sorted(items)]

    return {
        "schema": SCHEMA, "graph": {"contract": GRAPH_CONTRACT, "digest": d.graph}, "projectId": d.project, "sceneId": d.scene,
        "revision": d.revision, "takeId": d.take, "policy": d.policy,
        "frames": [
            {"id": f.id, "kind": f.kind, "axes": list(f.axes), "parent": f.parent, "toParent": step(f.step), "status": f.status,
             "sources": _src(f.sources)}
            for f in of(d.frames)
        ],
        "clocks": [{"id": c.id, "unit": c.unit, "perSecond": _num(c.per_second), "event": c.event} for c in of(d.clocks)],
        "variants": [
            {
                "id": v.id, "name": v.name, "choices": list(v.choices), "status": v.status, "sources": _src(v.sources),
                "bounds": {"unit": v.bounds[0], "least": written(v.bounds[1]), "most": written(v.bounds[2])} if v.bounds else None,
            }
            for v in of(d.variants)
        ],
        "claims": [claim(c) for c in of(d.claims)],
    }  # fmt: skip


# ------------------------------------------------------------------- rights


def view(d: Dimensions, policy: str, allowed: Collection[tuple[str, str]]) -> Dimensions:
    """What a reader may see who is allowed these records, each as its kind and id. The rest keeps its place and loses its content.

    Ids of claims, frames and variants stay readable, so an id may not say what the value is.

    A set that was read under another decision about rights is refused as a whole: what it holds may have been revoked since.
    """
    need(d.policy == policy, "RIGHTS_STALE", "read under another decision about rights; build it again")
    may = frozenset(allowed)

    def hidden(sources: Sequence[Source]) -> bool:
        return any((s.record, s.id) not in may for s in sources)

    def frame(f: Frame) -> Frame:
        if not hidden(f.sources):
            return f
        # A frame that lies in nothing has no step to hide, only the record it came from.
        return replace(f, sources=()) if f.parent is None else replace(f, step=None, status="withheld", sources=())

    frames = {k: frame(f) for k, f in d.frames.items()}
    variants = {k: replace(v, choices=(), bounds=None, status="withheld", sources=()) if hidden(v.sources) else v for k, v in d.variants.items()}

    def claim(c: Claim) -> Claim:
        gone = c.space == "experience.variant" and variants[str(c.frame)].status == "withheld"
        # The unit of a numeric variable goes with its bounds.
        unit = None if gone else c.unit
        if not (gone or hidden(c.sources) or c.status == "withheld"):
            return c
        return replace(
            c, status="withheld", value=None, unit=unit, authored=None, readings=(), valid=None, spread="unknown", spread_value=None,
            basis=None, evidence=None, method=None, sources=(),
        )  # fmt: skip

    return replace(d, frames=frames, variants=variants, claims={k: claim(c) for k, c in d.claims.items()})
