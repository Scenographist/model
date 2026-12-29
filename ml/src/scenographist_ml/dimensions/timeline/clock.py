"""Seconds, frames, samples and ticks as exact ratios. An index is always counted from the origin and never added up."""

from bisect import bisect_right
from dataclasses import dataclass
from fractions import Fraction
from itertools import pairwise

from ...canonical import Json, digest_of
from ...errors import need
from ...evaluation.cue_time import CLOCKS, Rate, text

#: The clock of the product's playback score, version 1.
TICKS = CLOCKS[1]


@dataclass(frozen=True, slots=True)
class Found:
    index: int
    #: Seconds since that frame or sample began. Zero is on the boundary, and the boundary belongs to what begins there.
    since: Fraction


@dataclass(frozen=True, slots=True)
class Grid:
    """Frames or samples of one length. `origin` is the show time at which number 0 begins."""

    rate: Rate
    origin: Fraction = Fraction(0)

    def start(self, index: int) -> Fraction:
        need(index >= 0, "OUT_OF_RANGE", "counted from 0")
        return self.origin + index * self.rate.each

    def locate(self, time: Fraction) -> Found:
        need(time >= self.origin, "OUT_OF_RANGE", "before the first one")
        index = (time - self.origin) // self.rate.each
        return Found(index, time - self.start(index))

    def exact(self, time: Fraction) -> int:
        found = self.locate(time)
        need(found.since == 0, "NOT_WHOLE", f"{text(found.since)} s after number {found.index} begins")
        return found.index

    def nearest(self, time: Fraction) -> tuple[int, Fraction]:
        """The number whose start is closest, and how far that start is from the time. In the middle it is the later one, as in the product."""
        need(time >= self.origin, "OUT_OF_RANGE", "before the first one")
        index = ((time - self.origin) / self.rate.each + Fraction(1, 2)) // 1
        return index, self.start(index) - time

    def record(self) -> dict[str, Json]:
        return {"num": self.rate.num, "den": self.rate.den, "origin": text(self.origin)}


@dataclass(frozen=True, slots=True)
class Stamps:
    """Frames of a recording that has no steady rate. Each begins at its own mark, in whole units of the file's time base."""

    #: Seconds in one unit.
    unit: Fraction
    marks: tuple[int, ...]
    #: Where the last frame ends. Nobody knows that from the marks.
    end: int
    origin: Fraction = Fraction(0)

    def __post_init__(self) -> None:
        need(self.unit > 0 and self.marks and all(a < b for a, b in pairwise((*self.marks, self.end))), "STAMPS_REFUSED", "marks have to rise")

    def start(self, index: int) -> Fraction:
        need(0 <= index < len(self.marks), "OUT_OF_RANGE", f"there are {len(self.marks)}")
        return self.origin + self.marks[index] * self.unit

    def locate(self, time: Fraction) -> Found:
        at = (time - self.origin) / self.unit
        need(self.marks[0] <= at < self.end, "OUT_OF_RANGE", "outside of the recording")
        index = bisect_right(self.marks, at) - 1
        return Found(index, time - self.start(index))


@dataclass(frozen=True, slots=True)
class TimeMap:
    """How the ticks of a score lie on frames and samples. The origin of each grid is kept, so an offset is never lost."""

    frames: Grid
    samples: Grid
    ticks: int = TICKS

    def __post_init__(self) -> None:
        need(self.ticks in CLOCKS.values(), "CLOCK_UNKNOWN", "a clock of the product")

    def seconds(self, tick: int) -> Fraction:
        return Fraction(tick, self.ticks)

    def tick(self, time: Fraction) -> tuple[int, Fraction]:
        """The closest tick, and how many ticks it lies after the time. Never used to add up times."""
        index = (time * self.ticks + Fraction(1, 2)) // 1
        return index, index - time * self.ticks

    def read(self, tick: int) -> dict[str, Json]:
        time = self.seconds(tick)
        frame, sample = self.frames.locate(time), self.samples.locate(time)
        return {
            "tick": tick,
            "seconds": text(time),
            "frame": frame.index,
            "afterFrame": text(frame.since),
            "sample": sample.index,
            "afterSample": text(sample.since),
        }

    @property
    def digest(self) -> str:
        return digest_of({"ticks": self.ticks, "frames": self.frames.record(), "samples": self.samples.record()})


def whole(time: Fraction, ticks: int = TICKS) -> int:
    """The first tick at or after a time."""
    return -((-time * ticks) // 1)
