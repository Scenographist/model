"""`planner.rank.shadow`: the answer of `planner.rank`, and beside it a receipt about a learned ranker (#339).

    python3 -m scenographist_ml.ranker.serving_worker --account A --project P [--model ID --checkpoint DIR --grant FILE]

Without a model, a permission or a reviewed authority it still answers, with the same bytes as `planner.rank`, and the
receipt says why no ranker was asked. There is no option for a stand-in: a test that wants one makes its own worker.
"""

from __future__ import annotations

import argparse
from collections.abc import Callable
from pathlib import Path
from typing import Final

from ..canonical import canonical, parse_json
from ..data.schema import read_sample
from ..errors import Refusal, need
from ..planner.baseline import revision_of
from ..planner.ranking_worker import buffer_of, build, context_of
from ..protocol import Answer, Failure, Job, Worker, serve
from .serving import Candidacy, beside, open_permitted
from .serving_grant import REVIEWED_SERVING, Permission, Use

NAME: Final = "scenographist-shadow-ranker"
VERSION: Final = "1"
CAPABILITY: Final = ("planner.rank.shadow", 1)


def _machine() -> str:
    from .authority import machine_fingerprint  # noqa: PLC0415 - loads PyTorch

    return machine_fingerprint()


def shadow(ranker: Candidacy | Refusal, account: str, project: str) -> Callable[[Job], Answer]:
    def rank(job: Job) -> Answer:
        try:
            raw = buffer_of(job, "sample")
            need(raw is not None and set(job.tensors) <= {"sample", "context", "context_scope"}, "INPUT_REFUSED", "one sample, and perhaps a context")
            task = read_sample(parse_json(raw or b"")).task
            context = context_of(job)
            job.check()
            caller = job.request["caller"]
            # One process serves one project. A permission is for that one, and never for whoever happens to ask.
            mine = (caller["accountId"], caller["projectId"]) == (account, project)
            asked = ranker if mine else Refusal("SCOPE_MISMATCH", "this process serves another account or project")
            answer, receipt = beside(task, revision_of(task), asked)
            return Answer(canonical({"response": answer.to_json(), "context": context, "shadow": receipt}))
        except Refusal as refusal:
            raise Failure(refusal.code, str(refusal)) from None

    return rank


def worker(ranker: Candidacy | Refusal, account: str, project: str) -> Worker:
    """The evidence is about the answer, and that is computed. What the ranker is stands in the receipt."""
    kind = "fixture" if not isinstance(ranker, Refusal) and ranker.evidence == "arithmetic-fixture" else "computed"
    return Worker(NAME, VERSION, build(), kind, {CAPABILITY: shadow(ranker, account, project)})


def opened(model: str | None, checkpoint: Path | None, grant: Path | None, use: Use) -> Candidacy | Refusal:
    if model is None or checkpoint is None:
        return Refusal("NO_MODEL", "no ranker was named")
    try:
        document = None
        # Before an authority exists there is no reason to read a file either.
        if REVIEWED_SERVING is not None and grant is not None:
            need(grant.stat().st_size <= 64 * 1024, "SERVING_NOT_AUTHORIZED", "that is no grant")
            document = parse_json(grant.read_bytes())
        return open_permitted(checkpoint, model, Permission(document, use, REVIEWED_SERVING))
    except Refusal as refusal:
        return refusal
    except OSError:
        return Refusal("CHECKPOINT_INCOMPLETE", "a file is missing or can't be read")


def main() -> None:
    p = argparse.ArgumentParser(prog="serving_worker", allow_abbrev=False)
    p.add_argument("--account", required=True)
    p.add_argument("--project", required=True)
    p.add_argument("--model")
    p.add_argument("--checkpoint", type=Path)
    p.add_argument("--grant", type=Path)
    a = p.parse_args()
    use = Use(a.account, a.project, build(), _machine)
    serve(worker(opened(a.model, a.checkpoint, a.grant, use), a.account, a.project))


if __name__ == "__main__":
    main()
