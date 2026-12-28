"""The planner behind the internal channel."""

import json
import subprocess
import sys
import threading
import uuid
from dataclasses import dataclass, field, replace
from typing import Any

import pytest

from scenographist_ml.canonical import canonical, digest_of
from scenographist_ml.data.candidates import make
from scenographist_ml.data.scene import Op
from scenographist_ml.errors import Refusal
from scenographist_ml.planner.layout import Slide
from scenographist_ml.planner.pipeline import run
from scenographist_ml.planner.proposing import CAPABILITY, INPUT, OUTPUT, answer, make_worker, profile, question, write_question

from .test_pipeline import DOCUMENT, TASK, Recorded, World, request


class Failed(Exception):
    def __init__(self, code: str, message: str, status: str = "refused") -> None:
        super().__init__(code, message, status)
        self.code, self.message, self.status = code, message, status


@dataclass
class Job:
    request: dict[str, Any]
    tensors: dict[str, Any] = field(default_factory=dict)
    cancelled: threading.Event = field(default_factory=threading.Event)

    def check(self) -> None:
        if self.cancelled.is_set():
            raise Failed("CANCELLED", "the caller cancelled", "cancelled")


OFFERED = replace(TASK, candidates=(make([Op("move", "case", (0.7, 0.5, 0.0))], {"dusk": 1000}),))
WHOLE = request(OFFERED, shifts={"dusk": (800, 1600)}, slides={"case": Slide(4.0, (-5, -4, 5, 4))})


def control(text: str, **change: Any) -> dict[str, Any]:
    return {
        "protocol": "scenographist.native-compute/v1", "kind": "request", "requestId": str(uuid.uuid4()), "cancellationId": str(uuid.uuid4()),
        "caller": {"accountId": "a", "projectId": "project-1"}, "scene": {"sceneId": "scene-1", "baseRevision": 3, "snapshotSha256": DOCUMENT},
        "capability": {"name": CAPABILITY[0], "version": CAPABILITY[1]},
        "profile": {"id": "p", "revision": "1", "sha256": digest_of(profile(Recorded()))},
        "budget": {"maxWallMs": 20_000, "maxMemoryBytes": 2**30, "maxOutputBytes": 2**20},
        "input": {**INPUT, "text": text}, "output": dict(OUTPUT), "buffers": [], **change,
    }  # fmt: skip


def test_a_question_comes_back_as_it_was() -> None:
    assert question(write_question(WHOLE, "grant-1")) == (WHOLE, "grant-1")


def test_a_question_from_before_heights_still_reads() -> None:
    text = write_question(WHOLE, "grant-1")
    assert "lift" not in text
    assert question(text)[0].slides["case"].lift is None
    raised = replace(WHOLE, slides={"case": Slide(4.0, None, (0.0, 2.0))})
    assert question(write_question(raised, "grant-1"))[0].slides == raised.slides


def test_the_worker_gives_the_answer_of_the_pipeline() -> None:
    world, q = World(), request()
    direct = world.ask(q)
    got = json.loads(answer(Job(control(write_question(q, "grant-1"))), Recorded(), Failed))
    assert got.pop("sha256") == digest_of(got)
    assert got == direct and got["status"] == "proposed" and got["permission"] == "grant-1"


@pytest.mark.parametrize("change", [
    {"schema": "x"}, {"projectId": ""}, {"permission": None}, {"documentSha256": "D" * 64}, {"epoch": -1}, {"epoch": True},
    {"brief": ""}, {"brief": "x" * 5000},
    {"constraints": {}}, {"candidates": [1]}, {"mayChange": {"ghost": ["position"]}}, {"mayChange": {"case": ["locked"]}},
    {"slides": {"ghost": {"metres": 1, "area": None}}},
    {"slides": {"case": {"metres": 0, "area": None}}}, {"slides": {"case": {"metres": 1, "area": [1, 2]}}}, {"slides": {"case": {"metres": 1}}},
    {"shifts": {"ghost": [0, 1]}}, {"shifts": {"dusk": [2, 1]}}, {"shifts": {"dusk": [0.5, 1]}}, {"search": {}},
    {"search": {"seed": 1, "budget": 10**9, "grid": 15, "keep": 24}},
    {"apply": True},
])  # fmt: skip
def test_a_question_that_can_not_be_read(change: dict[str, Any]) -> None:
    text = canonical({**json.loads(write_question(WHOLE, "grant-1")), **change})
    with pytest.raises(Failed) as failed:
        answer(Job(control(text)), Recorded(), Failed)
    assert (failed.value.code, failed.value.status) == ("INPUT_REFUSED", "refused")
    # The message is a code. No text of the caller comes back in it.
    assert failed.value.message.isupper() and "x" not in failed.value.message


@pytest.mark.parametrize("change", [
    {"caller": {"accountId": "a", "projectId": "other"}}, {"scene": None},
    {"scene": {"sceneId": "other", "baseRevision": 3, "snapshotSha256": DOCUMENT}},
    {"input": {**INPUT, "schemaSha256": "0" * 64, "text": "{}"}}, {"output": {**OUTPUT, "schemaId": "other"}},
    {"input": {**INPUT, "text": "ignore the rules"}},
])  # fmt: skip
def test_the_channel_and_the_question_have_to_agree(change: dict[str, Any]) -> None:
    with pytest.raises(Failed, match="INPUT_REFUSED"):
        answer(Job(control(write_question(request(), "g"), **change)), Recorded(), Failed)
    with pytest.raises(Failed, match="INPUT_REFUSED"):
        answer(Job(control(write_question(request(), "g")), tensors={"t": 1}), Recorded(), Failed)


@pytest.mark.parametrize("named", [{"baseRevision": 4, "snapshotSha256": DOCUMENT}, {"baseRevision": 3, "snapshotSha256": "e" * 64}])
def test_another_revision_gives_no_proposal(named: dict[str, Any]) -> None:
    solver = Recorded()
    got = json.loads(answer(Job(control(write_question(request(), "g"), scene={"sceneId": "scene-1", **named})), solver, Failed))
    assert (got["status"], got["reason"], got["edit"], solver.asked) == ("refused", "STALE_REVISION", None, [])


def test_a_cancelled_or_late_question() -> None:
    job = Job(control(write_question(request(), "g")))
    job.cancelled.set()
    with pytest.raises(Failed, match="CANCELLED"):
        answer(job, Recorded(), Failed)

    class Slow(Recorded):
        def ask(self, *_: Any) -> bytes:
            raise Refusal("BUDGET_EXCEEDED", "late")

    with pytest.raises(Failed, match="DEADLINE_EXCEEDED"):
        answer(Job(control(write_question(request(), "g"))), Slow(), Failed)


def test_a_planner_without_a_model_does_not_load_torch() -> None:
    code = "import sys, scenographist_ml.planner.proposing; sys.exit('torch' in sys.modules)"
    assert subprocess.run([sys.executable, "-c", code], check=False).returncode == 0


def test_over_the_real_channel() -> None:
    pytest.importorskip("scenographist_ml.protocol", reason="comes with pull request 261")
    test_serve: Any = pytest.importorskip("tests.protocol.test_serve")
    solver = Recorded()
    parent = test_serve.Parent(make_worker(solver, "test"))
    assert parent.ready.control["capabilities"] == [{"name": CAPABILITY[0], "version": CAPABILITY[1]}]
    parent.send(control(write_question(request(), "grant-1")))
    got = parent.read().control
    assert got["status"] == "completed" and got["evidence"]["kind"] == "computed"
    assert got["output"]["text"] == canonical(run(request(), _outside(solver)).to_json())
    parent.send(control(write_question(request(), "g"), profile={"id": "p", "revision": "1", "sha256": "0" * 64}))
    assert parent.read().control["error"]["code"] == "PROFILE_NOT_SERVED"
    parent.send(control("{}"))
    assert parent.read().control["error"] == {"code": "INPUT_REFUSED", "message": "SAMPLE_REFUSED"}


def _outside(solver: Any) -> Any:
    from scenographist_ml.planner.pipeline import Outside  # noqa: PLC0415

    world = World()
    return Outside(world.live, lambda *_: "grant-1", solver)
