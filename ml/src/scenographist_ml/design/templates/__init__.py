"""Fit an experience recipe to current product data and hand over a reversible preview."""

import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from fractions import Fraction

from ...canonical import Json, digest_of
from ...errors import Refusal, need
from ...planner.solver import Solver
from ...retrieval.design_assets import AssetVersion, Decide, Reference, ReleasedReference, Scope, find, resolve_reference
from ..art_direction import ViewPlan, check_view_references, edit_request, scene_objects
from .room import FitProof, Pose, Room, Solid, certify, metres, solid
from .schema import MAX_MM, CueSlot, MediaSlot, ObjectSlot, Recipe, Size, StyleSlot, read_recipe

__all__ = ["Binding", "Instance", "Preview", "Recipe", "Room", "adapt", "read_recipe"]


@dataclass(frozen=True, slots=True)
class Binding:
    project: str
    scene: str
    instance: str
    objects: Mapping[str, str]
    media: Mapping[str, AssetVersion]
    cues: Mapping[str, str]
    substitute: frozenset[str] = frozenset()
    new_boxes: Mapping[str, Size] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class Placed:
    slot: str
    object_id: str
    pose: Pose


@dataclass(frozen=True, slots=True)
class Instance:
    """Save only after accepting the Product change, with actual user edits in the live scene."""

    project: str
    scene: str
    id: str
    template: str
    version: int
    recipe_digest: str
    placed: tuple[Placed, ...]


@dataclass(frozen=True, slots=True)
class Media:
    slot: str
    status: str
    reference: ReleasedReference | None
    dimensions_mm: tuple[int, int, int] | None = None

    def to_json(self) -> Json:
        ref = self.reference
        return {
            "slot": self.slot,
            "status": self.status,
            "dimensionsMm": self.dimensions_mm,
            "reference": {
                "id": ref.asset.asset_id,
                "revision": ref.asset.revision,
                "sha256": ref.asset.sha256,
                "attribution": ref.attribution,
                "action": ref.action,
                "purpose": ref.purpose,
                "derivativeUse": ref.derivative_use,
            }
            if ref
            else None,
        }


@dataclass(frozen=True, slots=True)
class Preview:
    project: str
    scene_digest: str
    recipe_digest: str
    room: Room
    handles: tuple[tuple[str, str], ...]
    style_digest: str | None
    cues: tuple[tuple[str, str], ...]
    media: tuple[Media, ...]
    preserved: tuple[tuple[str, str], ...]
    questions: tuple[str, ...]
    proof: FitProof | None
    request: Json
    instance: Instance | None

    def to_json(self) -> Json:
        proof = self.proof
        return {
            "schema": "scenographist-model.template-preview/v1",
            "project": self.project,
            "sceneDigest": self.scene_digest,
            "recipeDigest": self.recipe_digest,
            "room": self.room.id,
            "frame": self.room.frame,
            "calibration": self.room.calibration_digest,
            "handles": dict(self.handles),
            "styleDigest": self.style_digest,
            "cueHooks": dict(self.cues),
            "media": [m.to_json() for m in self.media],
            "preserved": self.preserved,
            "questions": self.questions,
            "proof": {
                "route": proof.route,
                "questionDigest": proof.question_digest,
                "answerDigest": proof.answer_digest,
                "solverDigest": proof.solver_digest,
            }
            if proof
            else None,
            "sceneEditRequest": self.request,
        }


def _media(slot: MediaSlot, binding: Binding, catalogue: Sequence[Reference], scope: Scope, decide: Decide) -> Media:
    selected = binding.media.get(slot.id)
    if selected:
        released = resolve_reference(catalogue, scope, slot.request, selected, decide, derivative_use=slot.use)
        if isinstance(released, ReleasedReference):
            return Media(slot.id, "selected", released)
    if slot.id in binding.substitute:
        for match in find(catalogue, scope, slot.request, decide, derivative_use=slot.use):
            released = resolve_reference(catalogue, scope, slot.request, match.asset, decide, derivative_use=slot.use)
            if isinstance(released, ReleasedReference):
                return Media(slot.id, "substituted", released)
    return Media(slot.id, "placeholder", None, slot.request.dimensions_mm)


def _recheck_media(slot: MediaSlot, item: Media, catalogue: Sequence[Reference], scope: Scope, decide: Decide) -> Media:
    ref = item.reference
    if ref is None or resolve_reference(catalogue, scope, slot.request, ref.asset, decide, derivative_use=slot.use) == ref:
        return item
    return Media(slot.id, "placeholder", None, slot.request.dimensions_mm)


def _cues(scene: Mapping[str, Json]) -> set[str]:
    settings = scene.get("settings")
    score = settings.get("playback-score") if isinstance(settings, Mapping) else None
    cues = score.get("cues") if isinstance(score, Mapping) else None
    if not isinstance(cues, list | tuple):
        return set()
    return {str(c["id"]) for c in cues if isinstance(c, Mapping) and isinstance(c.get("id"), str)}


def _position(
    recipe: Recipe,
    room: Room,
    slot: ObjectSlot,
    body: Solid,
    prior: Placed | None,
) -> tuple[Pose, tuple[str, ...], tuple[str, ...]]:
    x, y, z = room.anchor(dict(recipe.anchors)[slot.anchor])
    wanted = Pose((x, y + body.size[1] / 2, z), (slot.turn + room.turn) % 4)
    if prior is None:
        return wanted, (), ()
    kept: list[str] = []
    conflicts: list[str] = []
    point, turn = wanted.point, wanted.turn
    if body.pose.point != prior.pose.point:
        if slot.fit == "fixed" and point != body.pose.point:
            conflicts.append(f"{slot.id}: customized position conflicts with fixed anchor")
        point = body.pose.point
        kept.append("position")
    if body.pose.turn != prior.pose.turn:
        if slot.fit == "fixed" and turn != body.pose.turn:
            conflicts.append(f"{slot.id}: customized rotation conflicts with fixed orientation")
        turn = body.pose.turn
        kept.append("rotation")
    return Pose(point, turn), tuple(kept), tuple(conflicts)


def _validate_binding(
    recipe: Recipe,
    scene: Mapping[str, Json],
    binding: Binding,
    scope: Scope,
    prior: Instance | None,
) -> None:
    need(
        binding.project == scene.get("projectId") == scope.project and binding.scene == scene.get("id") and scope.action == "derive",
        "TEMPLATE_REFUSED",
        "proposal scope does not bind this project and scene",
    )
    need(re.fullmatch(r"[a-z0-9][a-z0-9-]{0,95}", binding.instance) is not None, "TEMPLATE_REFUSED", "invalid instance ID")
    objects = {s.id for s in recipe.slots if isinstance(s, ObjectSlot)}
    media = {s.id for s in recipe.slots if isinstance(s, MediaSlot)}
    cues = {s.id for s in recipe.slots if isinstance(s, CueSlot)}
    need(
        (binding.objects.keys() | binding.new_boxes.keys()) <= objects
        and not binding.objects.keys() & binding.new_boxes.keys()
        and binding.media.keys() <= media
        and binding.substitute <= media
        and binding.cues.keys() <= cues,
        "TEMPLATE_REFUSED",
        "binding names an incompatible slot",
    )
    need(
        all(len(size) == 3 and all(type(value) is int and 0 < value <= MAX_MM for value in size) for size in binding.new_boxes.values()),
        "TEMPLATE_REFUSED",
        "invalid box dimensions",
    )
    need(len(set(binding.objects.values())) == len(binding.objects), "TEMPLATE_REFUSED", "object assigned more than once")
    need(all(a.project == binding.project for a in binding.media.values()), "TEMPLATE_REFUSED", "foreign media cannot be copied")
    if prior is None:
        return
    need(
        (prior.project, prior.scene, prior.id, prior.template) == (binding.project, binding.scene, binding.instance, recipe.id),
        "TEMPLATE_REFUSED",
        "instance identity mismatch",
    )
    need(
        recipe.version > prior.version or (recipe.version == prior.version and recipe.digest == prior.recipe_digest),
        "TEMPLATE_REFUSED",
        "version went backwards or was silently replaced",
    )
    need(
        all(
            p.slot in objects
            and (binding.objects.get(p.slot) == p.object_id or (p.slot in binding.new_boxes and _box_id(binding, recipe, p.slot) == p.object_id))
            for p in prior.placed
        ),
        "TEMPLATE_REFUSED",
        "migration would drop or rebind a placed slot",
    )


def _box_id(binding: Binding, recipe: Recipe, slot: str) -> str:
    return "template-" + digest_of([binding.project, binding.scene, binding.instance, recipe.id, slot])[:32]


def _new_box(slot: ObjectSlot, body: Solid) -> Json:
    w, h, d = map(metres, body.size)
    return {
        "id": body.id,
        "parentId": None,
        "name": slot.role,
        "group": "set",
        "role": slot.role,
        "kind": "box",
        "params": {},
        "position": body.pose.position(),
        "rotation": body.pose.rotation(),
        "size": {"width": w, "height": h, "depth": d},
        "status": "blockout",
        "asset": None,
        "material": None,
        "notes": None,
        "locked": False,
        "visible": True,
    }


def _place(
    recipe: Recipe,
    scene: Mapping[str, Json],
    room: Room,
    *,
    binding: Binding,
    prior: Instance | None,
) -> tuple[dict[str, Solid], list[Placed], list[tuple[str, str]], list[str]]:
    objects = scene_objects(scene)
    proofs: dict[str, Solid] = {}
    placed: list[Placed] = []
    preserved: list[tuple[str, str]] = []
    questions: list[str] = []
    earlier = {p.slot: p for p in prior.placed} if prior else {}
    for key, row in sorted(objects.items()):
        # Cameras and organizing volumes have no physical obstruction in the Product scene.
        if row.get("kind") not in {"camera", "volume"}:
            proofs[key] = solid(key, row)
    for slot in recipe.slots:
        if not isinstance(slot, ObjectSlot):
            continue
        object_id = binding.objects.get(slot.id)
        declared = binding.new_boxes.get(slot.id)
        if declared is not None:
            object_id = _box_id(binding, recipe, slot.id)
        obj = objects.get(object_id or "")
        previous = earlier.get(slot.id)
        if declared is not None and obj is not None and previous is None:
            questions.append(f"{slot.id}: instance box ID already exists")
            continue
        if declared is not None and obj is None and object_id is not None and previous is None:
            w, h, d = map(Fraction, declared)
            body = Solid(object_id, Pose((Fraction(0), h / 2, Fraction(0)), 0), (w, h, d), False)
        elif obj is not None and object_id is not None and obj.get("role") == slot.role and obj.get("kind") == "box":
            body = proofs[object_id]
        else:
            questions.append(f"{slot.id}: bind an editable box with role {slot.role}")
            continue
        if any(size < minimum for size, minimum in zip(body.size, slot.min_size, strict=True)):
            questions.append(f"{slot.id}: dimensions below required minimum")
            continue
        pose, kept, conflicts = _position(recipe, room, slot, body, earlier.get(slot.id))
        questions.extend(conflicts)
        if pose != body.pose and obj is not None and obj.get("locked") is not False:
            questions.append(f"{slot.id}: locked placement would move")
        projected = replace(body, pose=pose)
        floor = Fraction(room.origin_mm[1])
        if projected.heights[0] < floor or projected.heights[1] > floor + room.size_mm[1]:
            questions.append(f"{slot.id}: placement crosses floor or ceiling")
        preserved.extend((slot.id, field) for field in kept)
        placed.append(Placed(slot.id, object_id, pose))
        if object_id not in proofs:
            proofs[object_id] = body
    return proofs, placed, preserved, questions


def adapt(
    recipe: Recipe,
    scene: Mapping[str, Json],
    room: Room,
    binding: Binding,
    *,
    catalogue: Sequence[Reference],
    scope: Scope,
    decide: Decide,
    solver: Solver,
    style: ViewPlan | None = None,
    prior: Instance | None = None,
    check: Callable[[], None] = lambda: None,
) -> Preview:
    """Fit one bounded candidate. A Product validation and authority check still precede handoff."""
    _validate_binding(recipe, scene, binding, scope, prior)
    check()
    scene_digest = digest_of(scene)
    handles = tuple((s.id, digest_of([binding.project, binding.scene, binding.instance, recipe.id, s.id])) for s in recipe.slots)
    preview = Preview(binding.project, scene_digest, recipe.digest, room, handles, None, (), (), (), (), None, None, None)
    if room.scene_digest != scene_digest or room.known is not True:
        return replace(preview, questions=("room frame or calibration unavailable for this scene revision",))
    if any(size < minimum for size, minimum in zip(room.size_mm, recipe.min_room, strict=True)):
        return replace(preview, questions=("room dimensions below the template minimum",))

    cues, requirements = [], []
    current_style = (
        style if style is not None and style.scene_digest == scene_digest and style.view.space == room.id and not style.questions else None
    )
    if current_style is not None and check_view_references(current_style, catalogue, scope, decide) is not current_style:
        return replace(preview, questions=("art-direction reference authority changed",))
    style_roles = {s.role for s in current_style.settings} if current_style is not None else set()
    active_cues = _cues(scene)
    for slot in recipe.slots:
        if isinstance(slot, StyleSlot) and slot.role not in style_roles:
            requirements.append(f"{slot.id}: approve art direction for role {slot.role}")
        elif isinstance(slot, CueSlot):
            cue = binding.cues.get(slot.id)
            if cue is not None and cue in active_cues:
                cues.append((slot.id, cue))
            elif slot.required or cue is not None:
                requirements.append(f"{slot.id}: bind a current scene cue")
    preview = replace(preview, style_digest=current_style.style_digest if current_style is not None else None, cues=tuple(cues))
    media_slots = tuple(s for s in recipe.slots if isinstance(s, MediaSlot))
    try:
        existing, placements, preserved, questions = _place(recipe, scene, room, binding=binding, prior=prior)
    except Refusal as error:
        if error.code != "TEMPLATE_UNKNOWN":
            raise
        return replace(preview, questions=(*requirements, "qualified obstacle geometry unavailable"))
    if questions or requirements:
        return replace(preview, preserved=tuple(preserved), questions=tuple(requirements + questions))
    placed = {item.object_id: replace(existing[item.object_id], pose=item.pose) for item in placements}
    try:
        proof, blocked = certify(recipe, room, scene, tuple((existing | placed).values()), set(placed), solver=solver, check=check)
    except Refusal as error:
        if error.code not in {"TEMPLATE_UNKNOWN", "SOLVER_FAILED", "SOLVER_REFUSED", "SOLVER_UNTRUSTED", "BUDGET_EXCEEDED"}:
            raise
        return replace(preview, preserved=tuple(preserved), questions=("native fit verification unavailable",))
    if not proof:
        return replace(preview, preserved=tuple(preserved), questions=blocked)
    actions: list[Mapping[str, Json]] = []
    fields: dict[str, list[str]] = {}
    live_ids = scene_objects(scene).keys()
    slots = {s.id: s for s in recipe.slots if isinstance(s, ObjectSlot)}
    for item in placements:
        if item.object_id not in live_ids:
            actions.append({"type": "add", "object": _new_box(slots[item.slot], placed[item.object_id])})
            fields[item.object_id] = ["*"]
            continue
        old = existing[item.object_id].pose
        if item.pose.point != old.point:
            actions.append({"type": "move", "id": item.object_id, "position": item.pose.position()})
            fields.setdefault(item.object_id, []).append("position")
        if item.pose.turn != old.turn:
            actions.append({"type": "rotate", "id": item.object_id, "rotation": item.pose.rotation()})
            fields.setdefault(item.object_id, []).append("rotation")
    check()
    selected = tuple(_media(s, binding, catalogue, scope, decide) for s in media_slots)
    check()
    media = tuple(_recheck_media(slot, item, catalogue, scope, decide) for slot, item in zip(media_slots, selected, strict=True))
    if current_style is not None and check_view_references(current_style, catalogue, scope, decide) is not current_style:
        return replace(
            preview, style_digest=None, media=media, preserved=tuple(preserved),
            questions=("art-direction reference authority changed",), proof=proof,
        )  # fmt: skip
    unavailable = tuple(
        f"{slot.id}: authorized media unavailable" for slot, item in zip(media_slots, media, strict=True) if slot.required and item.reference is None
    )
    if unavailable:
        return replace(preview, media=media, preserved=tuple(preserved), questions=unavailable, proof=proof)
    return replace(
        preview,
        media=media,
        proof=proof,
        preserved=tuple(preserved),
        request=edit_request(scene, actions, fields, f"Fit experience template {recipe.id}"),
        instance=Instance(binding.project, binding.scene, binding.instance, recipe.id, recipe.version, recipe.digest, tuple(placements)),
    )
