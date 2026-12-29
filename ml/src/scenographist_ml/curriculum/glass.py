"""Light through clear things: the hard rules, the labels, the native query and whole fractions side by side (#388).

The hard rules of `data/scene.py` take clear glass for a wall. The labels of this set don't. Here every line of sight of
every edit is asked again, of the native program (`docs/native/material-visibility.md`) and of a calculation with
fractions that rounds nothing. The labels stay as they are, whatever comes out: this writes down where the four differ.

What is clear is a statement of this set: its generator says "clear glass" and means it, and says of everything else
that it hides. That is no fact about a product scene, where a name proves nothing.
"""

import contextlib
import math
import os
import struct
import subprocess
import threading
import uuid
from collections import Counter
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from typing import Any, Literal

from ..canonical import Json, canonical, digest_of, parse_json, sha256_hex
from ..data.candidates import Candidate
from ..data.scene import KINDS, Constraint, Scene, SceneObject, eye, in_the_way
from ..data.schema import judge, open_questions
from ..errors import Refusal, need
from ..protocol import KEY_BYTES, PROTOCOL, FrameReader, Tensor, describe, encode_frame
from .twins import GENERATOR, Case
from .witness import CLEAR, seen

LEDGER = "scenographist-model.glass-ledger/v1"
ANSWER = "sceno.model.scene-sight/v1"
SIGHT, BOXES = "scene.sight", "boxes.ask"
NONE = 0xFFFFFFFF
#: Kinds of rule that ask for a free line, or for one that is not.
LINES = ("sightline", "hidden")
#: Half the side of the small body that is sent along a line, in metres.
BODY = 0.05
SECONDS = 60.0
type Say = Literal["allowed", "refused", "unknown"]


# The program


class Program:
    """One process for all questions, one after the other. It is started only if its bytes have the expected digest."""

    def __init__(self, path: Path, sha256: str) -> None:
        path = path.resolve()
        need(path.is_file() and sha256_hex(path.read_bytes()) == sha256, "SOLVER_UNTRUSTED", "not the program of that digest")
        self._child = subprocess.Popen(  # noqa: S603 - a checked program, no arguments, no shell
            [str(path)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env={}, cwd=os.sep,
        )  # fmt: skip
        source, sink = self._child.stdout, self._child.stdin
        if source is None or sink is None:
            raise Refusal("SOLVER_FAILED", "a program without its pipes")
        self._key, self._sink, self._source, self._sent = os.urandom(KEY_BYTES), sink, source, 0
        self._reader = FrameReader(source, self._key, 16 * 1024 * 1024)
        sink.write(self._key)

    def __enter__(self) -> "Program":
        return self

    def __exit__(self, *_: object) -> None:
        self._child.kill()
        self._child.wait()
        # What was not sent to an ended program can't be sent any more.
        with contextlib.suppress(BrokenPipeError):
            self._sink.close()
        self._source.close()

    def ask(self, name: str, tensors: Sequence[Tensor]) -> Mapping[str, bytes]:
        schema: dict[str, Json] = {"schemaId": "sceno-native.steps", "schemaSha256": sha256_hex(b"sceno-native.steps")}
        request: dict[str, object] = {
            "protocol": PROTOCOL, "kind": "request", "requestId": str(uuid.uuid4()), "cancellationId": str(uuid.uuid4()),
            "caller": {"accountId": "sceno-ml-curriculum", "projectId": None}, "scene": None,
            "capability": {"name": name, "version": 1}, "profile": {"id": "none", "revision": "1", "sha256": "0" * 64},
            "budget": {"maxWallMs": int(SECONDS * 1000), "maxMemoryBytes": 2**32, "maxOutputBytes": 16 * 1024 * 1024},
            "input": {**schema, "text": "{}"}, "output": schema, "buffers": describe(tensors),
        }  # fmt: skip
        self._sent += 1
        # A program that says nothing any more is ended, and then the reader comes to an end as well.
        late = threading.Timer(SECONDS + 5, self._child.kill)
        late.start()
        try:
            for part in encode_frame(request, tensors, self._key, self._sent):
                self._sink.write(part)
            self._sink.flush()
            while (reply := self._reader.read()) is not None and reply.kind == "ready":
                pass
        except BrokenPipeError:
            reply = None
        finally:
            late.cancel()
        if reply is None or reply.kind != "response" or reply.control["requestId"] != request["requestId"]:
            raise Refusal("SOLVER_FAILED", "the program ended without an answer")
        if reply.control["status"] != "completed":
            raise Refusal("SOLVER_REFUSED", str((reply.control["error"] or {}).get("code"))[:64])
        return {t.name: bytes(t.data) for t in reply.tensors}


def _u32(tag: int, values: Sequence[int]) -> Tensor:
    return Tensor(f"data_{tag}", "u32", (len(values),), struct.pack(f"<{len(values)}I", *values))


def _u64(tag: int, values: Sequence[int]) -> Tensor:
    return Tensor(f"data_{tag}", "u64", (len(values),), struct.pack(f"<{len(values)}Q", *values))


def _f64(tag: int, values: Sequence[float]) -> Tensor:
    return Tensor(f"data_{tag}", "f64", (len(values),), struct.pack(f"<{len(values)}d", *values))


def _text(tag: int, raw: bytes) -> Tensor:
    return Tensor(f"text_{tag}", "u8", (len(raw),), raw)


def question(scene: Scene, lines: Sequence[tuple[SceneObject, SceneObject]], *, stated: bool = True) -> tuple[list[Tensor], str]:
    """The columns of a scene as `docs/native/interface.md` has them, and the lines. Kinds that take up no room, such as
    a zone or a camera, are sent as not shown. Without `stated` nothing is said about light, as for a product scene."""
    texts: dict[str, int] = {}

    def text(s: str) -> int:
        return texts.setdefault(s, len(texts))

    digest = scene.digest()
    names = [text(s) for s in ("domain-curriculum", scene.id, digest, digest)] * 2
    links, numbers = [], []
    for o in scene.objects:
        w, d, h = o.size
        links += [text(o.id), text(o.kind), NONE, NONE if o.material is None else text(o.material), 28 | KINDS[o.kind][0]]
        numbers += [*o.position, *o.rotation, 1.0, 1.0, 1.0, w, h, d]
    says = [
        {"about": "object", "id": o.id, "optics": "clear" if o.material in CLEAR else "opaque", "basis": "authored", "record": GENERATOR}
        for o in scene.objects if stated and KINDS[o.kind][0]
    ]  # fmt: skip
    asked = canonical({"statements": says, "lines": [{"from": [*eye(a)], "to": [*eye(b)], "ends": [a.id, b.id]} for a, b in lines]}).encode()
    raw, ends, end = [t.encode() for t in texts], [], 0
    for t in raw:
        end += len(t)
        ends.append(end)
    return [
        _text(10, b"".join(raw)), _u32(11, ends), _u32(12, names), _u64(13, [scene.revision, scene.revision, 0, 0]),
        _u32(14, links), _f64(15, numbers), _u32(16, []), _f64(17, []), _u32(18, []), _f64(19, []), _u32(20, []), _u64(21, []), _u32(22, []),
        _text(26, asked),
    ], sha256_hex(asked)  # fmt: skip


@dataclass(frozen=True, slots=True)
class Sight:
    verdict: str
    met: tuple[Mapping[str, Any], ...]


def look(program: Program, scene: Scene, lines: Sequence[tuple[SceneObject, SceneObject]], *, stated: bool = True) -> list[Sight]:
    """What the native query says. An answer about another scene or question is refused."""
    tensors, asked = question(scene, lines, stated=stated)
    said = parse_json(program.ask(SIGHT, tensors).get("text_1", b"null"))
    digest = scene.digest()
    ours = isinstance(said, dict) and said.get("schema") == ANSWER and said.get("question") == asked and said.get("sceneId") == scene.id
    need(ours, "SOLVER_FAILED", "an answer to another question")
    need(said["of"] == {"revision": scene.revision, "sceneDigest": digest, "viewDigest": digest}, "SOLVER_FAILED", "an answer about another revision")
    need(len(said["lines"]) == len(lines), "SOLVER_FAILED", "an answer of another length")
    return [Sight(line["verdict"], tuple(line["met"])) for line in said["lines"]]


def stopped(program: Program, a: SceneObject, b: SceneObject, pane: SceneObject) -> bool:
    """Whether a body of 10 cm that is sent along the line runs into the pane. It has no word about light: only boxes."""
    start, end, (low, high) = eye(a), eye(b), _sides(pane)
    numbers = [*(c - BODY for c in start), *(c + BODY for c in start), *(e - s for s, e in zip(start, end, strict=True)), 1.0]
    found = program.ask(BOXES, [
        _f64(1, [*map(float, low), *map(float, high)]), _u32(2, [1]), _u32(3, [3, 1, NONE, 1]), _f64(4, numbers),
    ])  # fmt: skip
    return struct.unpack("<I", found["data_1"]) == (1,)


# Fractions


@dataclass(frozen=True, slots=True)
class Crossed:
    """Where a line is in a box, as a part of its length. `through` is false for a line that only touches it."""

    enter: Fraction
    leave: Fraction
    through: bool


def _sides(o: SceneObject) -> tuple[list[Fraction], list[Fraction]]:
    """The corners of a box as the numbers are written. Quarter turns are done by swapping sides, others are refused."""
    w, d, h = (Fraction(repr(v)) for v in o.size)
    half = [w / 2, h / 2, d / 2]
    for turn, (i, j) in zip(o.rotation, ((1, 2), (0, 2), (0, 1)), strict=True):
        need(turn % 90 == 0, "SCENE_REFUSED", "only quarter turns can be done without rounding")
        if turn % 180:
            half[i], half[j] = half[j], half[i]
    at = [Fraction(repr(v)) for v in o.position]
    return [p - e for p, e in zip(at, half, strict=True)], [p + e for p, e in zip(at, half, strict=True)]


def _point(o: SceneObject) -> list[Fraction]:
    x, y, z = (Fraction(repr(v)) for v in o.position)
    return [x, y + Fraction(repr(o.size[2])) / 2 - Fraction(1, 10), z] if o.kind == "figure" else [x, y, z]


def crossed(a: SceneObject, b: SceneObject, o: SceneObject) -> Crossed | None:
    (low, high), start, end = _sides(o), _point(a), _point(b)
    enter, leave, through = Fraction(0), Fraction(1), True
    for k in range(3):
        step = end[k] - start[k]
        if step == 0:
            if not low[k] <= start[k] <= high[k]:
                return None
            through = through and low[k] < start[k] < high[k]
            continue
        near, far = sorted(((low[k] - start[k]) / step, (high[k] - start[k]) / step))
        enter, leave = max(enter, near), min(leave, far)
    return None if enter > leave else Crossed(enter, leave, through and enter < leave)


@dataclass(frozen=True, slots=True)
class Analytic:
    """What is on a line, nearest first, by fractions."""

    hides: tuple[tuple[str, Crossed], ...]
    clear: tuple[tuple[str, Crossed], ...]
    touched: tuple[str, ...]

    @property
    def free(self) -> bool:
        return not self.hides


def analytic(scene: Scene, a: SceneObject, b: SceneObject) -> Analytic:
    found = [(o, c) for o in scene.objects if o.id not in (a.id, b.id) and KINDS[o.kind][0] and (c := crossed(a, b, o)) is not None]
    found.sort(key=lambda f: (f[1].enter, f[0].id))
    sort = {glass: tuple((o.id, c) for o, c in found if c.through and (o.material in CLEAR) is glass) for glass in (True, False)}
    return Analytic(sort[False], sort[True], tuple(o.id for o, c in found if not c.through))


# The four side by side


@dataclass(frozen=True, slots=True)
class LineOf:
    """One line of sight that a rule asks for, in the room after an edit."""

    rule: Constraint
    a: SceneObject
    b: SceneObject
    #: What the hard rules, and the walk behind the labels, say about it: free or not.
    by_rules: bool
    by_walk: bool
    exact: Analytic
    native: Sight
    #: The same without a word about light.
    untold: Sight


@dataclass(frozen=True, slots=True)
class Edit:
    case: Case
    candidate: Candidate
    lines: tuple[LineOf, ...]
    #: Allowed by the hard rules, by the labels, and by the hard rules with the native answer in the place of their own.
    rules: bool
    label: bool
    native: Say
    #: The other rules that it breaks.
    also: tuple[str, ...]
    #: Clear things on a line of sight, and those of them that stop a small body on the same way.
    panes: int
    stopping: int


def _line(rule: Constraint, verdict: str) -> Say:
    wanted, other = ("visible", "occluded") if rule.kind == "sightline" else ("occluded", "visible")
    return "allowed" if verdict == wanted else "refused" if verdict == other else "unknown"


def edits(program: Program, case: Case) -> Iterator[Edit]:
    task = case.sample.task
    asks = [r for r in task.constraints if r.kind in LINES]
    for c in task.candidates:
        verdict = judge(task, c)
        also = tuple(sorted({str(w["code"]) for w in verdict.witnesses if w["code"] not in LINES}))
        after, lines = verdict.after, tuple[LineOf, ...]()
        if after is not None and asks:
            by_id = after.by_id()
            pairs = [(by_id[r.objects[0]], by_id[r.objects[1]]) for r in asks]
            told, untold = look(program, after, pairs), look(program, after, pairs, stated=False)
            lines = tuple(
                LineOf(r, a, b, not in_the_way(after, a, b), seen(after, a, b), analytic(after, a, b), t, u)
                for r, (a, b), t, u in zip(asks, pairs, told, untold, strict=True)
            )
        says = {_line(x.rule, x.native.verdict) for x in lines}
        no = also or after is None or open_questions(task, c) or "refused" in says
        native: Say = "refused" if no else "unknown" if "unknown" in says else "allowed"
        panes = [(x.a, x.b, after.by_id()[i]) for x in lines for i, _ in x.exact.clear] if after is not None else []
        stopping = sum(stopped(program, a, b, pane) for a, b, pane in panes)
        yield Edit(case, c, lines, c.id in case.by_rules, c.id in case.decision.allowed, native, also, len(panes), stopping)


# What is kept


def _on(line: LineOf) -> dict[str, Json]:
    """The things on a line by fractions, in metres from its start."""
    long = math.dist(eye(line.a), eye(line.b))

    def rows(found: Sequence[tuple[str, Crossed]]) -> list[Json]:
        return [{"id": i, "enterM": round(long * float(c.enter), 6), "leaveM": round(long * float(c.leave), 6)} for i, c in found]

    why = sorted({str(m["why"]) for m in line.native.met if m["why"]})
    return {
        "rule": line.rule.kind, "from": line.a.id, "to": line.b.id, "metres": round(long, 6),
        "freeByRules": line.by_rules, "freeByWalk": line.by_walk,
        "exact": {"hides": rows(line.exact.hides), "clear": rows(line.exact.clear), "touched": [*line.exact.touched]},
        "native": {"verdict": line.native.verdict, "why": why, "untold": line.untold.verdict},
    }  # fmt: skip


def reason(e: Edit) -> str:
    """Why two of the four differ, from the fractions alone. Whatever fits nothing stops the ledger."""
    if any(x.exact.touched for x in e.lines):
        return "touches-a-side"
    if e.native == "unknown" and e.rules is e.label is False:
        return "end-in-something-solid"
    wrong = [x for x in e.lines if x.by_rules != x.exact.free]
    if e.label and e.native == "allowed" and wrong and all(x.exact.free and x.exact.clear for x in wrong) and not e.also:
        return "only-clear-things-on-the-line"
    raise Refusal("LEDGER_REFUSED", f"nobody knows why {e.case.sample.id} and {e.candidate.id} differ")


def _far(x: LineOf) -> float:
    """The largest distance between the native metres and the fractions, for the things that both have on the line."""
    long = math.dist(eye(x.a), eye(x.b))
    exact = dict((*x.exact.hides, *x.exact.clear))
    both = [(m, exact[m["id"]]) for m in x.native.met if m["id"] in exact]
    return max((abs(m[k] - long * float(t)) for m, c in both for k, t in (("enterM", c.enter), ("leaveM", c.leave))), default=0.0)


def compare(path: Path, sha256: str, cases: Sequence[Case]) -> list[Edit]:
    with Program(path, sha256) as program:
        return [e for c in cases for e in edits(program, c)]


def ledger(found: Sequence[Edit], manifest_sha256: str, split: Mapping[str, str]) -> dict[str, Json]:
    """Every difference with its evidence, and what became of each glass twin. A held-out room is there as a digest only,
    as in the manifest. Refused if the walk and the fractions, or the fractions and the program, tell two stories."""
    lines = [x for e in found for x in e.lines]
    need(all(x.by_walk == x.exact.free for x in lines), "LEDGER_REFUSED", "the walk and the fractions differ")
    for x in lines:
        fits = x.native.verdict == "unknown" or (x.native.verdict == "visible") is x.exact.free
        need(fits and _far(x) < 1e-6, "LEDGER_REFUSED", "the program and the fractions differ")
        need(x.untold.verdict == ("unknown" if x.native.met else "visible"), "LEDGER_REFUSED", "something was certified without a statement")
    need(all(e.panes == e.stopping for e in found), "LEDGER_REFUSED", "a body went through a pane")
    need(all(e.native != "allowed" or e.label for e in found), "LEDGER_REFUSED", "the program allows what the labels forbid")

    def entry(of: str, e: Edit) -> dict[str, Json]:
        case, which = e.case, split[e.case.sample.id]
        same: dict[str, Json] = {
            "of": of, "sample": case.sample.id, "domain": case.domain, "change": case.change, "split": which, "reason": reason(e),
        }  # fmt: skip
        body: dict[str, Json] = {
            "candidate": e.candidate.id, "rules": e.rules, "label": e.label, "native": e.native, "lines": [_on(x) for x in e.lines],
        }  # fmt: skip
        return {**same, "evidenceSha256": digest_of(body), **({} if which == "test" else {"evidence": body})}

    def twin(case: Case) -> dict[str, Json]:
        own = {e.candidate.id: e for e in found if e.case.sample.id == case.sample.id}
        (best,) = (own[i] for i in case.decision.best)
        return {
            "of": "glass-twin", "sample": case.sample.id, "domain": case.domain, "split": split[case.sample.id], "edits": len(own),
            "allowedByRules": sum(e.rules for e in own.values()), "allowedByNative": sum(e.native == "allowed" for e in own.values()),
            "unknownByNative": sum(e.native == "unknown" for e in own.values()), "rightEdit": {"rules": best.rules, "native": best.native},
        }  # fmt: skip

    old, new = [e for e in found if e.rules != e.label], [e for e in found if e.native != ("allowed" if e.label else "refused")]
    twins = list({e.case.sample.id: e.case for e in found if e.case.change == "material"}.values())
    counts = Counter((e.rules, e.label, e.native) for e in found)
    body: dict[str, Json] = {
        "schema": LEDGER, "synthetic": True, "generator": GENERATOR, "manifestSha256": manifest_sha256, "answer": ANSWER,
        "statements": "the generator of this set says what is clear, and that all else hides; no product scene says so",
        "labels": "unchanged",
        "edits": len(found), "lines": len(lines),
        "outcomes": [{"rules": r, "label": w, "native": n, "edits": k} for (r, w, n), k in sorted(counts.items())],
        "lineOutcomes": [
            {"free": f, "rules": r, "native": n, "withoutStatements": u, "lines": k}
            for (f, r, n, u), k in sorted(Counter((x.exact.free, x.by_rules, x.native.verdict, x.untold.verdict) for x in lines).items())
        ],
        "panes": {"onLines": sum(e.panes for e in found), "stopABody": sum(e.stopping for e in found)},
        "counts": {"rules-against-labels": len(old), "native-against-labels": len(new), "glass-twin": len(twins)},
        "entries": [*(entry("rules-against-labels", e) for e in old), *(entry("native-against-labels", e) for e in new), *(twin(c) for c in twins)],
    }  # fmt: skip
    return {**body, "sha256": digest_of(body)}
