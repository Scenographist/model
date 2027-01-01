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
    derivative_uses: frozenset[str] = frozenset()
    texture_maps: frozenset[str] = frozenset()
    viewpoint: str | None = None


@dataclass(frozen=True, slots=True)
class Request:
    modality: Modality
    words: str = ""
    material: str | None = None
    dimensions_mm: Dimensions | None = None
    duration_ms: int | None = None
    loop: bool | None = None
    texture_maps: frozenset[str] = frozenset()
    viewpoint: str | None = None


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
        and question.texture_maps <= ref.texture_maps
        and (question.viewpoint is None or ref.viewpoint == question.viewpoint)
    )


def _cleared(ref: Reference, scope: Scope, decide: Decide) -> bool:
    lineage = (ref.asset, *ref.sources)
    if scope.action not in _ACTIONS or not ref.sources or any(item.project != scope.project for item in lineage):
        return False
    try:
        return all(decide(scope, item) is True for item in dict.fromkeys(lineage))
    except Exception:
        return False


def _attributed_for(ref: Reference, use: str | None) -> bool:
    return bool(ref.attribution) and all(credit.strip() for credit in ref.attribution) and (use is None or use in ref.derivative_uses)


def find(
    catalogue: Iterable[Reference],
    scope: Scope,
    question: Request,
    decide: Decide,
    *,
    derivative_use: str | None = None,
) -> tuple[Reference, ...]:
    """Apply project, purpose and fit filters before ranking. Recheck before returning up to five matches."""
    if derivative_use is not None and (scope.action != "derive" or not derivative_use.strip()):
        return ()
    words = _words(question.words)
    ranked: list[tuple[int, Reference]] = []
    authorised: dict[AssetVersion, set[Reference]] = {}
    for ref in catalogue:
        if _cleared(ref, scope, decide):
            authorised.setdefault(ref.asset, set()).add(ref)
    for descriptors in authorised.values():
        if len(descriptors) != 1:
            continue
        (ref,) = descriptors
        shared = len(words & _words(ref.title))
        if _fits(ref, question) and (shared or not words) and (derivative_use is None or _attributed_for(ref, derivative_use)):
            ranked.append((shared, ref))
    ranked.sort(key=lambda hit: (-hit[0], hit[1].asset.asset_id, hit[1].asset.revision, hit[1].asset.sha256))
    released: list[Reference] = []
    for _, ref in ranked:
        if _cleared(ref, scope, decide):
            released.append(ref)
        if len(released) == 5:
            break
    return tuple(released)


def _exact(catalogue: Iterable[Reference], scope: Scope, question: Request, selected: AssetVersion, decide: Decide) -> Reference | None:
    if selected.project != scope.project:
        return None
    matches = {ref for ref in catalogue if ref.asset == selected and _cleared(ref, scope, decide)}
    if len(matches) != 1:
        return None
    (ref,) = matches
    return ref if _fits(ref, question) else None


def prepare_template(
    catalogue: Iterable[Reference], scope: Scope, question: Request, selected: AssetVersion, decide: Decide
) -> Reference | Placeholder:
    """Prepare exact metadata for a saved slot. Render or apply through the use-specific release."""
    ref = _exact(catalogue, scope, question, selected, decide) if scope.action == "derive" else None
    return ref if ref is not None and _cleared(ref, scope, decide) else Placeholder(question.dimensions_mm)


@dataclass(frozen=True, slots=True)
class ReleasedReference:
    """Evidence for a single request. Consumers must resolve again before a new handoff."""

    asset: AssetVersion
    modality: Modality
    attribution: tuple[str, ...]
    action: AssetAction
    purpose: str
    derivative_use: str | None


def resolve_reference(
    catalogue: Iterable[Reference],
    scope: Scope,
    question: Request,
    selected: AssetVersion,
    decide: Decide,
    *,
    derivative_use: str | None = None,
) -> ReleasedReference | Placeholder:
    """Release attributed evidence for the exact revision and current purpose."""
    missing = Placeholder(question.dimensions_mm)
    if scope.action == "derive" and (derivative_use is None or not derivative_use.strip()):
        return missing
    ref = _exact(catalogue, scope, question, selected, decide)
    if ref is None or not _attributed_for(ref, derivative_use) or not _cleared(ref, scope, decide):
        return missing
    return ReleasedReference(ref.asset, ref.modality, ref.attribution, scope.action, scope.purpose, derivative_use)
