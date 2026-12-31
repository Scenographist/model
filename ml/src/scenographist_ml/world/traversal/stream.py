"""Plan synthetic cell transfers inside an externally supplied review scope."""

from dataclasses import dataclass
from hashlib import sha256
from typing import Literal

from scenographist_ml.errors import Refusal, need

from . import Asset, Scope, Traversal

type Tier = Literal["proxy", "detail"]
type Key = tuple[str, Tier]


@dataclass(frozen=True, kw_only=True)
class Transfer:
    scope: Scope
    cell: str
    tier: Tier
    asset: Asset
    epoch: int


@dataclass(frozen=True, kw_only=True)
class Input:
    device: Literal["keyboard", "touch", "gamepad"]
    action: Literal["select", "plan", "walk"]
    stop: str | None = None


@dataclass(frozen=True, kw_only=True)
class Selection:
    stop: str
    view: Literal["plan", "walk"]


def replay(world: Traversal, inputs: tuple[Input, ...]) -> Selection:
    """Compare normalized control traces without browser input or device calls."""
    need(len(inputs) <= 1024, "INPUT_BUDGET", "too many control events")
    stops = {route.stop.id: route for route in world.stops}
    selection = Selection(stop=world.spawn.id, view="walk")
    for event in inputs:
        if event.action == "select":
            if event.stop is None or event.stop not in stops:
                raise Refusal("STOP", "selection is not in this frozen take")
            stop = stops[event.stop]
            selection = Selection(stop=event.stop, view=selection.view if stop.cells is not None else "plan")
        elif event.action == "plan":
            selection = Selection(stop=selection.stop, view="plan")
        elif event.action == "walk" and stops[selection.stop].cells is not None:
            selection = Selection(stop=selection.stop, view="walk")
    return selection


class Cache:
    """One bounded in-flight transfer; active collision bytes can never be evicted."""

    def __init__(self, traversal: Traversal, memory_bytes: int):
        need(0 < memory_bytes <= 256 * 1024 * 1024, "MEMORY", "declare a bounded cell budget")
        self.traversal = traversal
        self.limit = memory_bytes
        self.active = traversal.spawn.cell
        self.pending: Transfer | None = None
        self._cancelled: Transfer | None = None
        self._epoch = 0
        self._resident: dict[Key, bytes] = {}
        self._cells = {c.id: c for c in traversal.cells}
        self.peak = 0
        self.bytes_loaded = 0

    @property
    def accounted_bytes(self) -> int:
        outstanding = self.pending or self._cancelled
        return sum(len(payload) for payload in self._resident.values()) + (outstanding.asset.size if outstanding else 0)

    def _live(self, scope: Scope, now_ms: int) -> None:
        need(scope == self.traversal.scope and 0 <= now_ms < scope.expires_ms, "SCOPE", "scope changed or expired")

    def cancel(self) -> None:
        if self.pending is not None:
            self._cancelled, self.pending = self.pending, None
        self._epoch += 1

    def finish_cancel(self, transfer: Transfer) -> None:
        """Release bytes once the local adapter confirms the obsolete read stopped."""
        need(transfer == self._cancelled, "STALE_CELL", "unknown cancelled transfer")
        self._cancelled = None

    def request(self, scope: Scope, cell: str, tier: Tier, *, now_ms: int) -> Transfer | None:
        self._live(scope, now_ms)
        need(self.pending is None and self._cancelled is None, "PREFETCH", "an active or cancelling transfer still holds its budget")
        need(cell == self.active or (self.active, cell) in self.traversal.links, "CELL_SCOPE", "cell is outside the verified next step")
        need(tier in ("proxy", "detail"), "TIER", "unsupported detail tier")
        key = cell, tier
        if key in self._resident:
            self._resident[key] = self._resident.pop(key)
            return None
        record = self._cells[cell]
        asset = record.proxy if tier == "proxy" else record.detail
        if asset is None:
            raise Refusal("TIER_UNAVAILABLE", "stop remains available in the labeled plan")
        pinned = (self.active, "proxy")
        candidates = sorted((k for k in self._resident if k != pinned), key=lambda k: k[1] != "detail")
        needed = self.accounted_bytes + asset.size - self.limit
        removed: list[Key] = []
        for candidate in candidates:
            if needed <= 0:
                break
            removed.append(candidate)
            needed -= len(self._resident[candidate])
        need(needed <= 0, "MEMORY", "pause and show the plan while collision or detail bytes cannot fit")
        for candidate in removed:
            del self._resident[candidate]
        self._epoch += 1
        self.pending = Transfer(scope=scope, cell=cell, tier=tier, asset=asset, epoch=self._epoch)
        self.peak = max(self.peak, self.accounted_bytes)
        return self.pending

    def accept(self, transfer: Transfer, payload: bytes, *, scope: Scope, now_ms: int) -> None:
        self._live(scope, now_ms)
        need(transfer == self.pending and transfer.scope == scope, "STALE_CELL", "cell transfer was cancelled or replaced")
        self.pending = None
        need(
            type(payload) is bytes and len(payload) == transfer.asset.size and sha256(payload).hexdigest() == transfer.asset.digest,
            "CELL_BYTES",
            "payload disagrees with the frozen cell",
        )
        self._resident[transfer.cell, transfer.tier] = payload
        self.bytes_loaded += len(payload)

    def cross(self, scope: Scope, cell: str, *, now_ms: int) -> None:
        self._live(scope, now_ms)
        need((self.active, cell) in self.traversal.links, "PORTAL", "the requested crossing has no verified opening")
        need(
            (self.active, "proxy") in self._resident and (cell, "proxy") in self._resident,
            "PAUSED",
            "collision proxy unavailable; retain the labeled stop and plan",
        )
        self._resident[cell, "proxy"] = self._resident.pop((cell, "proxy"))
        self.active = cell
        self.cancel()
