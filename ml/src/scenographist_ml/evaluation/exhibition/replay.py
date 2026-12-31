"""A deterministic projection of one synthetic metric exhibition take."""

from dataclasses import asdict, dataclass, replace
from fractions import Fraction
from typing import TypedDict


@dataclass(frozen=True)
class Take:
    project: str
    revision: int
    partition_mm: int
    opening_mm: tuple[int, int]
    works: tuple[str, ...]
    history: tuple[str, ...]

    def move(self, millimetres: int, approved: bool) -> "Take":
        if not approved:
            return self
        return replace(
            self,
            revision=self.revision + 1,
            partition_mm=self.partition_mm + millimetres,
            history=(*self.history, f"partition-x:{millimetres}"),
        )

    def save(self) -> dict[str, object]:
        return asdict(self)


def sightline(take: Take, observer: tuple[int, int], target: tuple[int, int]) -> bool:
    if not observer[0] < take.partition_mm < target[0]:
        raise ValueError("observer and target must straddle the partition")
    fraction = Fraction(take.partition_mm - observer[0], target[0] - observer[0])
    crossing_y = observer[1] + fraction * (target[1] - observer[1])
    return take.opening_mm[0] <= crossing_y <= take.opening_mm[1]


class Projection(TypedDict):
    sheet_x_mm: Fraction
    section_opening_mm: int
    arrival_mm: int
    route: str
    visible: bool
    station_cue_mm: int
    frame: int
    frame_seconds: Fraction
    walls: str
    display_grade: str
    speech: str | None
    caption: str


def projection(take: Take, *, quiet: bool, observer: tuple[int, int], target: tuple[int, int]) -> Projection:
    width = take.opening_mm[1] - take.opening_mm[0]
    crossing = sightline(take, observer, target)
    return {
        "sheet_x_mm": Fraction(take.partition_mm, 50),
        "section_opening_mm": width,
        "arrival_mm": take.partition_mm,
        "route": "pass" if width >= 1500 else "blocked",
        "visible": crossing,
        "station_cue_mm": 3000,
        "frame": 300,
        "frame_seconds": Fraction(300, 25),
        "walls": "f4f4f4",
        "display_grade": "warm",
        "speech": None if quiet else "Look across the opening",
        "caption": "Look across the opening",
    }


@dataclass(frozen=True)
class Job:
    project: str
    revision: int
    generation: int
    sources: tuple[str, ...]
    finished_at: int
    expires_at: int
    state: str


def delivery(job: Job, take: Take, *, generation: int, revoked: set[str], already_delivered: bool) -> str:
    if already_delivered:
        return "duplicate"
    if (
        job.project != take.project
        or job.revision != take.revision
        or job.generation != generation
        or not set(job.sources) <= set(take.works)
        or revoked.intersection(job.sources)
        or job.finished_at >= job.expires_at
    ):
        return "blocked"
    return "accepted" if job.state == "completed" else "failed"
