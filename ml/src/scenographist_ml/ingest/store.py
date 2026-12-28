"""What a worker holds, for as long as it may.

Everything lives in memory under project and use. A higher epoch removes the
project's records and everything that was made from them, under every use. `drop`
does the same for one projection, for a withdrawal that raises no epoch. There is
no other way to keep a vector, a score or a count. A withdrawal may come from
another thread than the one that computes.
"""

from collections.abc import Callable, Hashable, Sequence
from dataclasses import dataclass
from threading import RLock
from typing import Any

from ..errors import need
from .projection import Item, Projection


@dataclass(frozen=True, slots=True)
class Received:
    added: int
    unchanged: int
    removed: int


@dataclass(frozen=True, slots=True)
class Derived[T]:
    value: T
    reused: bool


class ProjectionStore:
    """`max_derived` counts values, not bytes. The oldest one goes first."""

    def __init__(self, max_derived: int = 100_000) -> None:
        self._epochs: dict[str, int] = {}
        self._held: dict[tuple[str, str], Projection] = {}
        self._derived: dict[tuple[str, str, str, Hashable], Any] = {}
        self._latest: dict[tuple[str, str], int] = {}
        self._dropped: dict[str, set[str]] = {}
        self._max = max_derived
        # Never held while something is computed, so a withdrawal waits for no model.
        self._lock = RLock()

    def _forget(self, project: str) -> int:
        for key in [k for k in self._held if k[0] == project]:
            del self._held[key]
        keys = [k for k in self._derived if k[0] == project]
        for derived in keys:
            del self._derived[derived]
        return len(keys)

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
            for key in [k for k, p in self._held.items() if k[0] == project and p.digest == digest]:
                del self._held[key]
                for derived in [k for k in self._derived if k[:2] == key]:
                    del self._derived[derived]
                    gone += 1
            return gone

    def receive(self, projection: Projection) -> Received:
        """Takes the whole set for one project and use. What is no longer in it goes, with what was made from it."""
        with self._lock:
            self.revoke(projection.project, projection.epoch)
            key = (projection.project, projection.use)
            need(projection.digest not in self._dropped.get(projection.project, ()), "ACCESS_WITHDRAWN", "this projection was withdrawn")
            need(projection.issued_at >= self._latest.get(key, 0), "STALE_PROJECTION", "a newer projection was taken already")
            self._latest[key] = projection.issued_at
            before = {i.subject for i in self._held[key].items} if key in self._held else set()
            after = {i.subject for i in projection.items}
            for derived in [k for k in self._derived if k[:2] == key and k[2] not in after]:
                del self._derived[derived]
            self._held[key] = projection
            return Received(len(after - before), len(after & before), len(before - after))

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

    def expire(self, now_ms: int) -> None:
        """Lets go of every project whose rights ran out, also when nobody asks for its records again."""
        with self._lock:
            for project in {k[0] for k, p in self._held.items() if now_ms >= p.expires_at}:
                self._forget(project)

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
                while self._derived and len(self._derived) >= self._max:
                    del self._derived[next(iter(self._derived))]
                self._derived[(project, use, item.subject, recipe)] = value
                result.append(Derived(value, False))
        return result

    def held(self) -> int:
        return len(self._derived)
