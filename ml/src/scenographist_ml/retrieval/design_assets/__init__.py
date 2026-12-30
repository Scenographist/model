"""Deterministic retrieval from an authorized metadata projection for one project.

The caller supplies current authority for each exact revision and source. The
catalogue and the fit checks confer no permission to read or use an original.
"""

import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from typing import Final, Literal

type Modality = Literal["visual", "material", "spatial", "sound"]
type Dimensions = tuple[int, int, int]
type AssetAction = Literal["preview", "derive", "export"]
_ACTIONS: Final = frozenset({"preview", "derive", "export"})


@dataclass(frozen=True, slots=True)
class AssetVersion:
    project: str
    asset_id: str
    revision: str
    sha256: str


@dataclass(frozen=True, slots=True)
class Scope:
    project: str
    principal: str
    action: AssetAction
    purpose: str
    audience: str
    venue: str
    territory: str


type Decide = Callable[[Scope, AssetVersion], bool]


@dataclass(frozen=True, slots=True)
class Reference:
    asset: AssetVersion
    sources: tuple[AssetVersion, ...]
    modality: Modality
    title: str
    material: str | None = None
    dimensions_mm: Dimensions | None = None
    size_resolved: bool = False
    duration_ms: int | None = None
    loop: bool | None = None
    attribution: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class Request:
    modality: Modality
    words: str = ""
    material: str | None = None
    dimensions_mm: Dimensions | None = None
    duration_ms: int | None = None
    loop: bool | None = None


@dataclass(frozen=True, slots=True)
class Placeholder:
    dimensions_mm: Dimensions | None


def _words(text: str) -> frozenset[str]:
    return frozenset(re.findall(r"[^\W_]+", text.casefold()))


def _fits(ref: Reference, question: Request) -> bool:
    return (
        ref.modality == question.modality
        and (ref.dimensions_mm is None or ref.size_resolved)
        and (question.dimensions_mm is None or ref.dimensions_mm == question.dimensions_mm)
        and (question.material is None or (ref.material or "").casefold() == question.material.casefold())
        and (question.duration_ms is None or ref.duration_ms == question.duration_ms)
        and (question.loop is None or ref.loop is question.loop)
    )


def _cleared(ref: Reference, scope: Scope, decide: Decide) -> bool:
    lineage = (ref.asset, *ref.sources)
    if scope.action not in _ACTIONS or not ref.sources or any(item.project != scope.project for item in lineage):
        return False
    try:
        return all(decide(scope, item) is True for item in dict.fromkeys(lineage))
    except Exception:
        return False


def find(catalogue: Iterable[Reference], scope: Scope, question: Request, decide: Decide) -> tuple[Reference, ...]:
    """Apply project, purpose and fit filters before ranking. Recheck before returning up to five matches."""
    words = _words(question.words)
    ranked: list[tuple[int, Reference]] = []
    for ref in catalogue:
        if not _cleared(ref, scope, decide) or not _fits(ref, question):
            continue
        shared = len(words & _words(ref.title))
        if shared or not words:
            ranked.append((shared, ref))
    ranked.sort(key=lambda hit: (-hit[0], hit[1].asset.asset_id, hit[1].asset.revision, hit[1].asset.sha256))
    released: list[Reference] = []
    for _, ref in ranked:
        if _cleared(ref, scope, decide):
            released.append(ref)
        if len(released) == 5:
            break
    return tuple(released)


def prepare_template(
    catalogue: Iterable[Reference], scope: Scope, question: Request, selected: AssetVersion, decide: Decide
) -> Reference | Placeholder:
    """Resolve the exact saved revision again before reuse. A placeholder contains only the requested dimensions."""
    if scope.action == "derive" and selected.project == scope.project:
        for ref in catalogue:
            if ref.asset == selected and _fits(ref, question) and _cleared(ref, scope, decide):
                return ref
    return Placeholder(question.dimensions_mm)
