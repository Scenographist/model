"""What a worker holds, for as long as it may.

Everything lives in memory under project and use. A higher epoch removes the
project's records and everything that was made from them, under every use. `drop`
does the same for one projection, for a withdrawal that raises no epoch. There is
no other way to keep a vector, a score or a count. A withdrawal may come from
another thread than the one that computes.

The texts themselves stay only while they are worked on: `settle` lets them go and
keeps what was made, under the same digest, epoch and end.
"""

from collections.abc import Callable, Hashable, Iterable, Sequence
from dataclasses import dataclass
from threading import RLock
from typing import Any

from ..errors import need
from .projection import Item, Projection

type _RecordIdentity = tuple[str, str, str, tuple[str, ...], tuple[str, ...]]


def _records(items: Iterable[Item]) -> dict[str, _RecordIdentity]:
    return {i.subject: (i.id, i.revision, i.text_sha256, i.sources, i.corrections) for i in items}


@dataclass(frozen=True, slots=True)
class Received:
    added: int
    unchanged: int
    removed: int


@dataclass(frozen=True, slots=True)
class _Settled:
    """What has to be known of a projection whose texts are gone."""

    digest: str
    epoch: int
    expires_at: int
    records: dict[str, _RecordIdentity]


@dataclass(frozen=True, slots=True)
class Derived[T]:
    value: T
    reused: bool


def _size(value: object) -> int:
    size = getattr(value, "nbytes", 0)
    return size if isinstance(size, int) else 0


class ProjectionStore:
    """At most `max_derived` values, and `max_bytes` for those that know their size, as arrays do. The oldest one goes first."""

    def __init__(self, max_derived: int = 100_000, max_bytes: int = 256 * 1024 * 1024) -> None:
        self._epochs: dict[str, int] = {}
        self._held: dict[tuple[str, str], Projection] = {}
        self._settled: dict[tuple[str, str], _Settled] = {}
        self._derived: dict[tuple[str, str, str, Hashable], Any] = {}
        self._latest: dict[tuple[str, str], int] = {}
        self._dropped: dict[str, set[str]] = {}
        self._max, self._max_bytes, self._bytes = max_derived, max_bytes, 0
        # Never held while something is computed, so a withdrawal waits for no model.
        self._lock = RLock()

    def _remove(self, keys: Iterable[tuple[str, str, str, Hashable]]) -> int:
        gone = 0
        for key in keys:
            self._bytes -= _size(self._derived.pop(key))
            gone += 1
        return gone

    def _forget(self, project: str) -> int:
        for held in (self._held, self._settled):
            for key in [k for k in held if k[0] == project]:
                del held[key]
        return self._remove([k for k in self._derived if k[0] == project])

    def settle(self, projection: Projection) -> None:
        """The work on it is done, or was stopped. Its texts go. Asked again, it has to be sent again."""
        with self._lock:
            key = (projection.project, projection.use)
            if self._held.get(key) is projection:
                del self._held[key]
                self._settled[key] = _Settled(projection.digest, projection.epoch, projection.expires_at, _records(projection.items))

    def sweep(self, now_ms: int) -> int:
        """Ends what has run out, for every project. Without it, that waits for the next question about the project."""
        with self._lock:
            out = {k[0] for held in (self._held, self._settled) for k, p in held.items() if now_ms >= p.expires_at}
            return sum(self._forget(project) for project in out)

    def revoke(self, project: str, epoch: int) -> int:
        """Rights changed. Returns how many derived values went. An epoch never goes back."""
        with self._lock:
            need(epoch >= self._epochs.get(project, 0), "STALE_EPOCH", "a newer state of the rights is known")
            if epoch == self._epochs.get(project):
                return 0
            self._epochs[project] = epoch
            self._dropped.pop(project, None)
            for key in [k for k in self._latest if k[0] == project]:
                del self._latest[key]
            return self._forget(project)

    def drop(self, project: str, digest: str) -> int:
        """One projection is withdrawn. It is not taken again, also when this comes first. Returns how many derived values went."""
        with self._lock:
            self._dropped.setdefault(project, set()).add(digest)
            gone = 0
            for held in (self._held, self._settled):
                for key in [k for k, p in held.items() if k[0] == project and p.digest == digest]:
                    del held[key]
                    gone += self._remove([k for k in self._derived if k[:2] == key])
            return gone

    def receive(self, projection: Projection) -> Received:
        """Takes the whole set for one project and use. What is no longer in it goes, with what was made from it."""
        with self._lock:
            self.revoke(projection.project, projection.epoch)
            key = (projection.project, projection.use)
            need(projection.digest not in self._dropped.get(projection.project, ()), "ACCESS_WITHDRAWN", "this projection was withdrawn")
            need(projection.issued_at >= self._latest.get(key, 0), "STALE_PROJECTION", "a newer projection was taken already")
            self._latest[key] = projection.issued_at
            settled = self._settled.pop(key, None)
            before = _records(self._held[key].items) if key in self._held else settled.records if settled else {}
            after = _records(projection.items)
            self._remove([k for k in self._derived if k[:2] == key and before.get(k[2]) != after.get(k[2])])
            self._held[key] = projection
            unchanged = sum(before.get(subject) == record for subject, record in after.items())
            return Received(len(after) - unchanged, unchanged, len(before) - unchanged)

    def items(self, project: str, use: str, *, epoch: int, now_ms: int) -> tuple[Item, ...]:
        """All of them or a refusal. A caller with an older idea of the rights gets nothing."""
        with self._lock:
            held = self._held.get((project, use))
            need(held is not None and held.epoch == epoch == self._epochs.get(project), "NOT_HELD", "nothing is held for this project, use and epoch")
            assert held is not None  # noqa: S101 - for the type checker
            if now_ms >= held.expires_at:
                self._forget(project)
                need(False, "RIGHTS_EXPIRED", "a right has run out")
            return held.items

    def check_epoch(self, project: str, epoch: int) -> None:
        """What was asked under older rights can't leave under newer ones, also when it used no record."""
        with self._lock:
            need(epoch == self._epochs.get(project), "STALE_EPOCH", "a newer state of the rights is known")

    def check_current(self, projection: Projection, *, now_ms: int) -> None:
        """A result can leave only under the exact projection used to compute it."""
        with self._lock:
            self.items(projection.project, projection.use, epoch=projection.epoch, now_ms=now_ms)
            need(self._held.get((projection.project, projection.use)) is projection, "ACCESS_WITHDRAWN", "the projection was replaced")
            need(now_ms >= projection.issued_at, "RIGHTS_EXPIRED", "the projection is not yet valid")

    def derive[T](
        self,
        project: str,
        use: str,
        items: Sequence[Item],
        recipe: Hashable,
        compute: Callable[[Sequence[Item]], Sequence[T]],
        *,
        epoch: int,
        now_ms: int,
    ) -> list[Derived[T]]:
        """One value for each item. Only the missing ones are computed, in one call.

        `recipe` names everything else that decides the result, such as the exact model.
        """
        with self._lock:
            allowed = {i.subject: i for i in self.items(project, use, epoch=epoch, now_ms=now_ms)}
            held = self._held[(project, use)]
            need(all(allowed.get(i.subject) is i for i in items), "NOT_HELD", "an item is not held for this project and use")
            out = [Derived(self._derived[k], True) if (k := (project, use, i.subject, recipe)) in self._derived else None for i in items]
        missing = [i for i, known in zip(items, out, strict=True) if known is None]
        values = compute(missing) if missing else ()
        need(len(values) == len(missing), "DERIVED_COUNT", "there is not one value for each item")
        made = iter(values)
        with self._lock:
            # The rights may have changed while it was computed.
            need(self._held.get((project, use)) is held, "ACCESS_WITHDRAWN", "the rights changed during the work")
            result: list[Derived[T]] = []
            for item, known in zip(items, out, strict=True):
                if known is not None:
                    result.append(known)
                    continue
                value = next(made)
                size = _size(value)
                while self._derived and (len(self._derived) >= self._max or self._bytes + size > self._max_bytes):
                    self._remove([next(iter(self._derived))])
                if size <= self._max_bytes:
                    self._derived[(project, use, item.subject, recipe)] = value
                    self._bytes += size
                result.append(Derived(value, False))
        return result

    def held(self) -> int:
        """Derived values."""
        return len(self._derived)

    def items_held(self) -> int:
        """Records whose text is in memory now."""
        with self._lock:
            return sum(len(p.items) for p in self._held.values())
