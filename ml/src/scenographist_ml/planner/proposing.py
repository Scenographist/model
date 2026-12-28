"""The planner as a compute process behind the internal channel (#222): one frozen question in, one proposal out.

The process gets no way back to the live scene. So the caller compares revision, document and rights once more
before anybody sees the proposal, and the product's proposer (#22) does it again. Nothing is applied here.

`scenographist_ml.protocol` comes with pull request 261. Until it is merged, only `question` and `answer` can run.
"""

import threading
from collections.abc import Callable, Mapping
from importlib import import_module
from typing import Any, Protocol

from .. import __version__
from ..canonical import Json, canonical, digest_of, parse_json
from ..data.scene import read_constraint, read_scene
from ..data.schema import MAX_BRIEF, MAX_CANDIDATES, Task, closed, read_candidate, read_objective, read_timing
from ..errors import Refusal, need
from .baseline import Revision
from .layout import Search, Slide
from .pipeline import FIELDS, SCHEMA, Live, Outside, Request, run
from .score import WISHES
from .solver import Solver
from .tools import Budget

QUESTION = "sceno.model.layout-question/v1"
CAPABILITY = ("scene.layout.propose", 1)
MAX_TEXT = 1_000_000
_FIELDS = (
    "schema", "projectId", "documentSha256", "epoch", "permission", "scene", "brief", "constraints", "objectives", "timing", "candidates",
    "mayChange", "slides", "shifts", "search",
)  # fmt: skip
_SEARCH = ("seed", "budget", "grid", "keep")
#: What a caller names as the schemas of input and output. A changed field gives another digest. The channel takes no slash.
INPUT: Mapping[str, str] = {
    "schemaId": QUESTION.replace("/", "."),
    "schemaSha256": digest_of([QUESTION, list(_FIELDS), list(_SEARCH), sorted(FIELDS.items())]),
}
OUTPUT: Mapping[str, str] = {"schemaId": SCHEMA.replace("/", "."), "schemaSha256": digest_of([SCHEMA])}


class Job(Protocol):
    """The part of the channel's job that is used here."""

    @property
    def request(self) -> Mapping[str, Any]: ...
    @property
    def tensors(self) -> Mapping[str, Any]: ...
    @property
    def cancelled(self) -> threading.Event: ...
    def check(self) -> None: ...


def write_question(q: Request, permission: str) -> str:
    """What `question` reads. The caller has asked for the permission and names it."""
    t = q.task
    return canonical({
        "schema": QUESTION, "projectId": q.project, "documentSha256": q.document_sha256, "epoch": q.epoch, "permission": permission,
        "scene": t.scene.to_json(), "brief": t.brief, "constraints": [c.to_json() for c in t.constraints],
        "objectives": [o.to_json() for o in t.objectives], "timing": t.timing.to_json(), "candidates": [c.to_json() for c in t.candidates],
        "mayChange": {i: sorted(f) for i, f in q.may_change.items()},
        "slides": {
            i: {"metres": s.metres, "area": list(s.area) if s.area else None, **({"lift": list(s.lift)} if s.lift else {})}
            for i, s in q.slides.items()
        },
        "shifts": {i: list(s) for i, s in q.shifts.items()},
        "search": {k: getattr(q.search, k) for k in _SEARCH},
    })  # fmt: skip


def _number(v: object) -> bool:
    return isinstance(v, int | float) and not isinstance(v, bool)


def question(text: str) -> tuple[Request, str]:
    """The request and the reference of its permission. Anything unknown or missing refuses all of it."""
    v = closed(parse_json(text, 4 * MAX_TEXT), _FIELDS, "a question")
    names = all(isinstance(v[k], str) and 0 < len(v[k]) <= 200 for k in ("projectId", "permission"))
    digest = v["documentSha256"]
    need(v["schema"] == QUESTION and names, "QUESTION_REFUSED", "another version, or a name is missing")
    need(isinstance(digest, str) and len(digest) == 64 and not set(digest) - set("0123456789abcdef"), "QUESTION_REFUSED", "a digest")
    need(type(v["epoch"]) is int and 0 <= v["epoch"] < 2**53, "QUESTION_REFUSED", "an epoch")
    need(isinstance(v["brief"], str) and 0 < len(v["brief"]) <= MAX_BRIEF, "QUESTION_REFUSED", "a brief")
    lists, maps = ("constraints", "objectives", "candidates"), ("mayChange", "slides", "shifts")
    need(all(isinstance(v[k], list) for k in lists) and all(isinstance(v[k], dict) for k in maps), "QUESTION_REFUSED", "a list or a map")
    need(len(v["candidates"]) <= MAX_CANDIDATES, "QUESTION_REFUSED", "too many candidates")

    scene, timing = read_scene(v["scene"]), read_timing(v["timing"])
    rules, wishes = tuple(map(read_constraint, v["constraints"])), tuple(read_objective(o, scene, timing) for o in v["objectives"])
    candidates = tuple(map(read_candidate, v["candidates"]))
    need(len({c.id for c in candidates}) == len(candidates), "QUESTION_REFUSED", "a candidate appears twice")

    may, objects = v["mayChange"], scene.by_id()
    fields = all(isinstance(f, list) and all(x in FIELDS.values() for x in f) for f in may.values())
    need(fields and set(may) | set(v["slides"]) <= set(objects), "QUESTION_REFUSED", "permission for something that isn't there")
    need(set(v["shifts"]) <= set(timing.cues), "QUESTION_REFUSED", "a cue that isn't there")
    slides = {}
    for i, s in v["slides"].items():
        # `lift` came later. Without it nothing is raised, so a question from before still reads the same.
        s = closed({"lift": None, **s} if isinstance(s, dict) else s, ("metres", "area", "lift"), "a slide")  # noqa: PLW2901
        area, lift = s["area"], s["lift"]
        need(_number(s["metres"]) and 0 < s["metres"] <= 10_000, "QUESTION_REFUSED", "a distance")
        need(area is None or (isinstance(area, list) and len(area) == 4 and all(map(_number, area))), "QUESTION_REFUSED", "an area")
        need(lift is None or (isinstance(lift, list) and len(lift) == 2 and all(map(_number, lift))), "QUESTION_REFUSED", "a lift")
        slides[i] = Slide(s["metres"], None if area is None else (area[0], area[1], area[2], area[3]), None if lift is None else (lift[0], lift[1]))
    for s in v["shifts"].values():
        need(isinstance(s, list) and len(s) == 2 and all(type(n) is int for n in s) and s[0] <= s[1], "QUESTION_REFUSED", "a range of ticks")
    search = closed(v["search"], _SEARCH, "a search")
    need(all(type(n) is int for n in search.values()), "QUESTION_REFUSED", "a search")

    task = Task(scene, v["brief"], rules, wishes, timing, candidates)
    allowed = {i: frozenset(f) for i, f in may.items()}
    shifts = {i: (s[0], s[1]) for i, s in v["shifts"].items()}
    return Request(v["projectId"], task, digest, v["epoch"], allowed, slides, shifts, Search(**search)), v["permission"]


def answer(job: Job, solver: Solver | None, failure: Callable[[str, str, str], Exception]) -> str:
    """The proposal as text. A question that can't be read is the caller's mistake; every other end is a proposal."""
    control = job.request
    try:
        need(all(control["input"][k] == INPUT[k] for k in INPUT), "QUESTION_REFUSED", "another input schema")
        need(all(control["output"][k] == OUTPUT[k] for k in OUTPUT), "QUESTION_REFUSED", "another output schema")
        need(not job.tensors, "QUESTION_REFUSED", "there is nothing to do with tensors here")
        q, permission = question(control["input"]["text"])
        named = control["scene"]
        need(named is not None and control["caller"]["projectId"] == q.project, "QUESTION_REFUSED", "another project")
        need(named["sceneId"] == q.task.scene.id, "QUESTION_REFUSED", "another scene")
    except Refusal as refusal:
        raise failure("INPUT_REFUSED", refusal.code, "refused") from None
    # The channel says which revision was meant. If the text holds another, the pipeline ends with STALE_REVISION.
    live = Live(Revision(named["sceneId"], named["baseRevision"], q.task.scene.digest()), named["snapshotSha256"], q.epoch)
    seconds = min(Budget().max_seconds, control["budget"]["maxWallMs"] / 1000)
    made = run(q, Outside(lambda: live, lambda *_: permission, solver, cancelled=job.cancelled.is_set), budget=Budget(max_seconds=seconds))
    # Cancelled or late by the channel's own clock.
    job.check()
    if made.reason == "BUDGET_EXCEEDED":
        raise failure("DEADLINE_EXCEEDED", "the planner ran out of time", "failed")
    return canonical(made.to_json())


def profile(solver: Solver) -> dict[str, Json]:
    """What has to be the same for the same question to get the same answer."""
    return {
        "capability": list(CAPABILITY),
        "input": dict(INPUT),
        "output": dict(OUTPUT),
        "solverSha256": solver.sha256,
        "scorer": WISHES,
        "weights": None,
    }


def make_worker(solver: Solver, build: str) -> Any:
    """For `scenographist_ml.protocol.serve`. No weights are admitted, so its evidence is computed and never of a model."""
    try:
        protocol: Any = import_module("scenographist_ml.protocol")
    except ModuleNotFoundError as error:
        raise Refusal("PROTOCOL_MISSING", "the internal channel is not part of this version") from error

    def handle(job: Job) -> Any:
        return protocol.Answer(answer(job, solver, protocol.Failure))

    return protocol.Worker("sceno-ml-planner", __version__, build, "computed", {CAPABILITY: handle}, digest_of(profile(solver)), max_payload_bytes=0)


def serve(solver: Solver, build: str) -> None:
    worker = make_worker(solver, build)
    import_module("scenographist_ml.protocol").serve(worker)


def describe(solver: Solver) -> dict[str, object]:
    """What a caller has to put into its requests."""
    return {"profile": profile(solver), "profileSha256": digest_of(profile(solver))}
