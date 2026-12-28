"""The deterministic planner as a process that answers over the internal channel.

`python3 -m scenographist_ml.planner.ranking_worker` serves `planner.rank`: a frozen sample goes in, and the ranked
edits come out, or a reason for having none. A scene context may come along. Then the request also says which
scene and which rights the context has to belong to, and one that does not fit ends the request. No weights are
loaded here, so the evidence is `computed`. Learned weights run in another process (`ranker/serving.py`), and nothing
in a request to this one can ask for them.
"""

import hashlib
from collections.abc import Mapping
from pathlib import Path
from typing import Any, Final

from ..canonical import Json, canonical, parse_json
from ..context import read_context
from ..data.schema import read_sample
from ..errors import Refusal, need
from ..protocol import Answer, Failure, Job, Worker, serve
from .baseline import plan, revision_of
from .receipt import receipt
from .score import WISHES, explain_wishes, wishes

NAME: Final = "scenographist-planner"
VERSION: Final = "1"
MAX_BYTES: Final = 4 * 1024 * 1024
_SCOPE: Final = frozenset({"scene", "revision", "sha256", "epoch", "nowMs"})


def build() -> str:
    """The digest of the package's own source, so that a receipt names what ran."""
    root, digest = Path(__file__).resolve().parent.parent, hashlib.sha256()
    for path in sorted(root.rglob("*.py")):
        digest.update(f"{path.relative_to(root).as_posix()}\0".encode() + hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


#: Read once, at the start: what a process runs is what it loaded, not what lies on the disk later.
BUILD: Final = build()


def _buffer(job: Job, name: str) -> bytes | None:
    tensor = job.tensors.get(name)
    if tensor is None:
        return None
    raw = bytes(tensor.data)
    need(tensor.dtype == "u8" and len(raw) <= MAX_BYTES, "INPUT_REFUSED", f"{name} is no text that is short enough")
    return raw


def _context(job: Job) -> Json:
    raw, about = _buffer(job, "context"), _buffer(job, "context_scope")
    need((raw is None) == (about is None), "INPUT_REFUSED", "a context comes with what it has to belong to")
    if raw is None or about is None:
        return None
    scope: Any = parse_json(about)
    need(isinstance(scope, Mapping) and scope.keys() == _SCOPE, "INPUT_REFUSED", "the scope of the context has other fields")
    context = read_context(
        raw, project=job.request["caller"]["projectId"] or "", scene=scope["scene"], revision=scope["revision"], scene_sha256=scope["sha256"],
        purpose="plan", epoch=scope["epoch"], now_ms=scope["nowMs"],
    )  # fmt: skip
    return {
        "digest": context.digest, "answerable": context.answerable, "items": [i.id for i in context.items],
        "missing": [{"code": m.code, "subject": m.subject} for m in context.missing],
    }  # fmt: skip


def rank(job: Job) -> Answer:
    try:
        raw = _buffer(job, "sample")
        need(raw is not None and set(job.tensors) <= {"sample", "context", "context_scope"}, "INPUT_REFUSED", "one sample, and perhaps a context")
        task = read_sample(parse_json(raw or b"")).task
        # A context that is old or foreign ends the request before anything is ranked.
        context = _context(job)
        job.check()
        response = plan(task, revision_of(task), wishes, WISHES, explain=explain_wishes)
        own = receipt(task, response, evidence="computed", runtime=NAME, version=VERSION, source_sha256=BUILD)
        return Answer(canonical({"response": response.to_json(), "context": context, "receipt": own}))
    except Refusal as refusal:
        raise Failure(refusal.code, str(refusal)) from None


def worker() -> Worker:
    return Worker(NAME, VERSION, BUILD, "computed", {("planner.rank", 1): rank})


if __name__ == "__main__":
    serve(worker())
