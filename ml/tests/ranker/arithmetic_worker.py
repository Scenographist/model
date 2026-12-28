"""The shadow worker with a formula where a network would be, for tests of the real channel. It is started by its path.

It lies among the tests on purpose: nothing in `src` can start it, and its evidence is `fixture`, which the control
side refuses.
"""

import sys
from collections.abc import Sequence
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src"))

from scenographist_ml.data.candidates import Candidate
from scenographist_ml.data.schema import Task
from scenographist_ml.protocol import serve
from scenographist_ml.ranker.serving import Evidence, Identity
from scenographist_ml.ranker.serving_grant import Artifact
from scenographist_ml.ranker.serving_worker import worker

NONE = "0" * 64
NAMED = Artifact("arithmetic", NONE, NONE, NONE, NONE, NONE, NONE, NONE, "none")


class Arithmetic:
    """Fewer operations are better, and the later of two equal ones comes first."""

    evidence: Evidence = "arithmetic-fixture"

    def begin(self, candidates: int) -> None:
        pass

    def score(self, task: Task, candidates: Sequence[Candidate]) -> list[float]:
        return [i / 1000 - len(c.ops) for i, c in enumerate(candidates)]

    def release(self) -> Identity:
        return Identity(NAMED, NONE, NONE, 0)


if __name__ == "__main__":
    serve(worker(Arithmetic(), "a", "project-1"))
