"""One art-direction review across canonical scenes and named deliverables."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import cast

from ...canonical import Json, digest_of
from ...errors import need
from ...retrieval.design_assets import Decide, Reference, Scope
from . import Direction, Observation, View, ViewPlan, _identity, check_view_references, compare_view, compile_view

type DeliverableKey = tuple[str, str]


@dataclass(frozen=True, slots=True)
class Deliverable:
    scene: Mapping[str, Json]
    view: View


@dataclass(frozen=True, slots=True)
class Portfolio:
    style_digest: str
    entries: tuple[tuple[str, ViewPlan], ...]

    def to_json(self) -> Json:
        return {
            "schema": "scenographist-model.art-direction-portfolio/v1",
            "styleDigest": self.style_digest,
            "deliverables": [{"scene": scene, "plan": plan.to_json()} for scene, plan in self.entries],
        }


def assemble(
    direction: Direction,
    deliverables: Sequence[Deliverable],
    catalogue: Sequence[Reference],
    scope: Scope,
    *,
    decide: Decide,
) -> Portfolio:
    """Compile separate Product edit requests against one admitted snapshot per scene."""
    need(0 < len(deliverables) <= 64, "STYLE_REFUSED", "invalid number of deliverables")
    seen: set[DeliverableKey] = set()
    frozen: dict[str, str] = {}
    pending = []
    for delivery in deliverables:
        scene, view = delivery.scene, delivery.view
        scene_id = scene.get("id")
        need(isinstance(scene_id, str) and _identity(scene_id), "STYLE_REFUSED", "deliverable needs a canonical scene ID")
        scene_id = cast("str", scene_id)
        key = (scene_id, view.id)
        need(key not in seen, "STYLE_REFUSED", "deliverable repeats a scene and view")
        seen.add(key)
        need(view.camera is not None or view.medium not in ("still", "video"), "STYLE_REFUSED", "visual deliverable needs a named camera")
        fingerprint = digest_of(scene)
        need(frozen.setdefault(scene_id, fingerprint) == fingerprint, "STYLE_REFUSED", "mixed revisions of a scene in one portfolio")
        pending.append((scene_id, compile_view(direction, scene, view, catalogue, scope, decide=decide)))
    entries = tuple((scene_id, check_view_references(plan, catalogue, scope, decide)) for scene_id, plan in pending)
    return Portfolio(direction.digest, entries)


def review_deliverables(
    portfolio: Portfolio,
    observations: Mapping[DeliverableKey, Observation],
    registrations: Mapping[DeliverableKey, str],
) -> dict[DeliverableKey, tuple[str, ...]]:
    """Compare independently registered observations for each scene and view."""
    expected = {(scene, plan.view.id) for scene, plan in portfolio.entries}
    need(
        observations.keys() <= expected and registrations.keys() <= expected,
        "STYLE_REFUSED",
        "render evidence belongs to another deliverable",
    )
    result: dict[DeliverableKey, tuple[str, ...]] = {}
    for scene, plan in portfolio.entries:
        key = (scene, plan.view.id)
        observation, registration = observations.get(key), registrations.get(key)
        result[key] = (
            compare_view(plan, observation, registration)
            if observation is not None and registration is not None
            else (*plan.questions, "missing registered observation")
        )
    return result
