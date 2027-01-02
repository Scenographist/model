"""Adopt existing dataset admission and study consent as live authorities."""

from collections.abc import Callable
from typing import Final

from ...errors import need
from ...ingest.projection import Projection
from ...ingest.store import ProjectionStore

AUTHORIZATION_USE: Final = "evaluate"


class ProjectionRights:
    """Adapt a held #218 evaluate projection to #337's exact-source Rights interface.

    The grant provider names each synthetic catalogue row with its approved metadata
    digest in the verified source lineage. No projection text is copied to the dataset.
    """

    def __init__(self, store: ProjectionStore, projection: Projection, *, project: str, clock_ms: Callable[[], int]) -> None:
        need(
            (projection.project, projection.use) == (project, AUTHORIZATION_USE),
            "DATASET_SCOPE",
            "the projection does not authorize this project or use",
        )
        self._store = store
        self._projection = projection
        self._clock = clock_ms
        self._store.check_current(projection, now_ms=clock_ms())
        proofs: dict[tuple[str, str], set[str]] = {}
        for row in projection.items:
            if row.license and set(row.classification) <= {"public", "licensed"} and not row.corrections and row.conflict_group is None:
                for source in row.sources:
                    proofs.setdefault((row.canonical_id, source), set()).add(row.subject)
        self._allowed = {pair: next(iter(subjects)) for pair, subjects in proofs.items() if len(subjects) == 1}

    def epoch(self) -> int:
        self._store.check_current(self._projection, now_ms=self._clock())
        return self._projection.epoch

    def reference(self, source: str, sha256: str, purpose: str) -> str | None:
        self.epoch()
        return self._allowed.get((f"affect-dataset:{source}", sha256)) if purpose == "evaluation" else None
