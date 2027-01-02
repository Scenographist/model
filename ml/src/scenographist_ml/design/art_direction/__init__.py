"""Model-side art direction bound to canonical product scenes and deliverables."""

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Literal, cast

from ...canonical import Json, digest_of
from ...errors import need
from ...retrieval.design_assets import AssetVersion, Decide, Reference, ReleasedReference, Request, Scope, resolve_reference

type Layer = Literal["project", "space", "object", "shot", "lock"]
type Channel = Literal[
    "palette",
    "scene-paint",
    "material",
    "finish",
    "roughness",
    "shape",
    "texture",
    "texture-scale",
    "fixture-light",
    "grade",
    "typography",
    "composition",
    "video",
    "sound",
    "atmosphere",
]
type Medium = Literal["scene", "still", "video", "sound"]
type Value = str | int
_LAYERS = {"project": 0, "space": 1, "object": 2, "shot": 3, "lock": 4}
_CHANNELS = frozenset(
    {
        "palette",
        "scene-paint",
        "material",
        "finish",
        "roughness",
        "shape",
        "texture",
        "texture-scale",
        "fixture-light",
        "grade",
        "typography",
        "composition",
        "video",
        "sound",
        "atmosphere",
    }
)
_PAINT = frozenset({"scene-paint", "material", "fixture-light"})
_COLOR = re.compile(r"(srgb|display-p3):#[0-9a-f]{6}")
_ID = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}")


def _identity(value: str) -> bool:
    return isinstance(value, str) and _ID.fullmatch(value) is not None


def _value(channel: Channel, value: Value) -> bool:
    if channel == "roughness":
        return type(value) is int and 0 <= value <= 1000  # thousandths
    if channel == "texture-scale":
        return type(value) is int and 0 < value <= 100_000  # millimetres
    if not isinstance(value, str) or not value.strip() or len(value) > 300:
        return False
    if channel in {"palette", "fixture-light"}:
        color = _COLOR.fullmatch(value)
        return color is not None and (channel != "fixture-light" or color[1] == "srgb")
    return _identity(value) if channel in {"scene-paint", "material"} else True


@dataclass(frozen=True, slots=True)
class ReferenceChoice:
    selected: AssetVersion
    query: Request
    derivative_use: str | None = None


@dataclass(frozen=True, slots=True)
class Setting:
    channel: Channel
    role: str
    layer: Layer
    target: str
    value: Value
    source: str
    variant: str | None = None
    reference: ReferenceChoice | None = None
    fallback: Value | None = None

    def __post_init__(self) -> None:
        need(self.layer in _LAYERS and self.channel in _CHANNELS, "STYLE_REFUSED", "unknown scope or style channel")
        need(
            _identity(self.target) and _identity(self.role) and (self.variant is None or _identity(self.variant)),
            "STYLE_REFUSED",
            "scope target, role and variant use stable identifiers",
        )
        need(
            isinstance(self.source, str) and 0 < len(self.source.strip()) <= 300 and _value(self.channel, self.value),
            "STYLE_REFUSED",
            "invalid value or missing provenance",
        )
        need(
            self.fallback is None or (self.reference is not None and self.layer != "lock" and _value(self.channel, self.fallback)),
            "STYLE_REFUSED",
            "fallback requires a reference, a valid value and an unlocked setting",
        )
        need(self.channel not in _PAINT or self.layer in {"object", "lock"}, "STYLE_REFUSED", "physical edits must name an exact object")


@dataclass(frozen=True, slots=True)
class Direction:
    project: str
    id: str
    revision: int
    settings: tuple[Setting, ...]
    exclusions: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        need(
            _identity(self.project) and _identity(self.id) and type(self.revision) is int and self.revision >= 1,
            "STYLE_REFUSED",
            "invalid direction identity",
        )
        need(
            0 < len(self.settings) <= 512
            and len(self.exclusions) <= 64
            and all(isinstance(item, str) and 0 < len(item.strip()) <= 300 for item in self.exclusions),
            "STYLE_REFUSED",
            "invalid number of settings or exclusions",
        )
        need(all(s.layer != "project" or s.target == self.project for s in self.settings), "STYLE_REFUSED", "foreign project setting")

    @property
    def digest(self) -> str:
        return digest_of(
            {
                "project": self.project,
                "id": self.id,
                "revision": self.revision,
                "exclusions": self.exclusions,
                "settings": [
                    {
                        "channel": s.channel,
                        "role": s.role,
                        "layer": s.layer,
                        "target": s.target,
                        "value": s.value,
                        "source": s.source,
                        "variant": s.variant,
                        "fallback": s.fallback,
                        "reference": _choice(s.reference) if s.reference else None,
                    }
                    for s in self.settings
                ],
            }
        )


def _choice(choice: ReferenceChoice) -> Json:
    q = choice.query
    asset = choice.selected
    return {
        "asset": [asset.project, asset.asset_id, asset.revision, asset.sha256],
        "use": choice.derivative_use,
        "modality": q.modality,
        "text": q.words,
        "size": q.dimensions_mm,
        "material": q.material,
        "duration": q.duration_ms,
        "loop": q.loop,
        "viewpoint": q.viewpoint,
        "textureMaps": sorted(q.texture_maps),
    }


@dataclass(frozen=True, slots=True)
class View:
    id: str
    space: str
    variant: str
    medium: Medium
    subjects: frozenset[str]
    camera: str | None = None

    def __post_init__(self) -> None:
        need(
            all(_identity(i) for i in (self.id, self.space, self.variant, *self.subjects))
            and len(self.subjects) <= 512
            and self.medium in {"scene", "still", "video", "sound"}
            and (self.camera is None or _identity(self.camera)),
            "STYLE_REFUSED",
            "invalid view, medium, camera or subject",
        )


@dataclass(frozen=True, slots=True)
class Resolved:
    channel: Channel
    role: str
    value: Value
    layer: Layer
    target: str
    source: str
    fallback: bool
    reference: ReleasedReference | None
    subject: str | None
    choice: ReferenceChoice | None = None


@dataclass(frozen=True, slots=True)
class ViewPlan:
    style_digest: str
    scene_digest: str
    view: View
    settings: tuple[Resolved, ...]
    questions: tuple[str, ...]
    request: Json
    exclusions: tuple[str, ...]

    @property
    def digest(self) -> str:
        return digest_of(self.to_json())

    def to_json(self) -> Json:
        return {
            "schema": "scenographist-model.art-direction-view/v1",
            "styleDigest": self.style_digest,
            "sceneDigest": self.scene_digest,
            "view": {
                "id": self.view.id,
                "space": self.view.space,
                "variant": self.view.variant,
                "medium": self.view.medium,
                "subjects": sorted(self.view.subjects),
                "camera": self.view.camera,
            },
            "settings": [_resolved(s) for s in self.settings],
            "questions": self.questions,
            "sceneEditRequest": self.request,
            "exclusions": self.exclusions,
        }


def _resolved(setting: Resolved) -> Json:
    ref = setting.reference
    return {
        "channel": setting.channel,
        "role": setting.role,
        "value": setting.value,
        "layer": setting.layer,
        "target": setting.target,
        "source": setting.source,
        "fallback": setting.fallback,
        "subject": setting.subject,
        "reference": {
            "id": ref.asset.asset_id,
            "revision": ref.asset.revision,
            "digest": ref.asset.sha256,
            "attribution": ref.attribution,
            "purpose": ref.purpose,
            "action": ref.action,
            "derivativeUse": ref.derivative_use,
        }
        if ref
        else None,
    }


def _rank(setting: Setting) -> tuple[int, bool]:
    return _LAYERS[setting.layer], setting.variant is not None


def _resolve(
    rules: Sequence[Setting],
    catalogue: Sequence[Reference],
    scope: Scope,
    *,
    decide: Decide,
    subject: str | None,
) -> tuple[Resolved | None, str | None]:
    rank = max(map(_rank, rules))
    active = {s for s in rules if s.layer == "lock" or _rank(s) == rank}
    if len(active) != 1:
        sample = rules[0]
        return None, f"conflicting settings for {sample.channel}/{sample.role}"
    (rule,) = active
    choice = rule.reference
    ref = resolve_reference(catalogue, scope, choice.query, choice.selected, decide, derivative_use=choice.derivative_use) if choice else None
    if choice and not isinstance(ref, ReleasedReference):
        if rule.fallback is None:
            return None, f"reference unavailable for {rule.channel}/{rule.role}"
        return Resolved(rule.channel, rule.role, rule.fallback, rule.layer, rule.target, "authored fallback", True, None, subject), None
    return Resolved(
        rule.channel, rule.role, rule.value, rule.layer, rule.target, rule.source, False, ref if isinstance(ref, ReleasedReference) else None,
        subject, choice,
    ), None  # fmt: skip


def scene_objects(scene: Mapping[str, Json]) -> dict[str, Mapping[str, Json]]:
    """Read the fields needed from a product scene already admitted by its contract."""
    raw = scene.get("objects")
    need(isinstance(raw, list | tuple) and len(raw) <= 20_000, "SCENE_REFUSED", "missing canonical objects")
    rows = cast("Sequence[Json]", raw)
    result: dict[str, Mapping[str, Json]] = {}
    for row in rows:
        need(isinstance(row, Mapping), "SCENE_REFUSED", "invalid canonical object")
        item = cast("Mapping[str, Json]", row)
        key = item.get("id")
        need(isinstance(key, str) and key not in result, "SCENE_REFUSED", "missing or duplicate object ID")
        result[cast("str", key)] = item
    return result


def edit_request(
    scene: Mapping[str, Json],
    actions: Sequence[Mapping[str, Json]],
    fields: Mapping[str, Sequence[str]],
    intent: str,
) -> Json:
    """Envelope from the established edit-proposal interface. Product validates every operation."""
    if not actions:
        return None
    return {
        "contract": "scenographist-model.edit-request/v1",
        "sceneId": scene["id"],
        "projectId": scene["projectId"],
        "baseRevision": scene["revision"],
        "sceneDigest": digest_of(scene),
        "intent": intent,
        "mayChange": fields,
        "body": {
            "kind": "edit",
            "openQuestions": [],
            "actions": [{"kind": "operation", "op": action, "units": {"length": "m", "angle": "deg"}} for action in actions],
        },
    }


def _groups(direction: Direction, view: View) -> list[tuple[str | None, list[Setting]]]:
    applicable = {
        "project": {direction.project},
        "space": {view.space},
        "object": view.subjects,
        "shot": {view.id},
        "lock": {direction.project, view.space, view.id, *view.subjects},
    }
    groups: dict[tuple[Channel, str], list[Setting]] = {}
    for setting in direction.settings:
        if setting.target in applicable[setting.layer] and setting.variant in (None, view.variant):
            groups.setdefault((setting.channel, setting.role), []).append(setting)
    result: list[tuple[str | None, list[Setting]]] = []
    for (channel, _), rules in sorted(groups.items()):
        defaults: list[Setting] = []
        targeted: dict[str, list[Setting]] = {}
        for rule in rules:
            if channel in _PAINT or rule.layer == "object" or (rule.layer == "lock" and rule.target in view.subjects):
                targeted.setdefault(rule.target, []).append(rule)
            else:
                defaults.append(rule)
        if defaults:
            result.append((None, defaults))
        for subject, specific in sorted(targeted.items()):
            result.append((subject, [*defaults, *specific]))
    return result


def compile_view(
    direction: Direction,
    scene: Mapping[str, Json],
    view: View,
    catalogue: Sequence[Reference],
    scope: Scope,
    *,
    decide: Decide,
) -> ViewPlan:
    need(scene.get("projectId") == direction.project == scope.project, "STYLE_REFUSED", "wrong project")
    objects = scene_objects(scene)
    need(view.subjects <= objects.keys(), "STYLE_REFUSED", "required subject missing from scene")
    need(
        view.camera is None or (view.camera in objects and objects[view.camera].get("kind") == "camera"), "STYLE_REFUSED", "camera missing from scene"
    )
    resolved: list[Resolved] = []
    questions: list[str] = []
    for subject, rules in _groups(direction, view):
        setting, question = _resolve(rules, catalogue, scope, decide=decide, subject=subject)
        if setting:
            resolved.append(setting)
        if question:
            questions.append(question)
    ops: dict[tuple[str, str], Mapping[str, Json]] = {}
    for setting in resolved:
        if setting.channel not in _PAINT:
            continue
        if setting.reference and setting.reference.action != "derive":
            questions.append(f"derivative authority required for {setting.role}")
            continue
        target = setting.target
        obj = objects.get(target)
        if obj is None or target not in view.subjects:
            questions.append(f"unknown edit target for {setting.role}")
            continue
        if setting.channel == "fixture-light":
            params = obj.get("params")
            if obj.get("kind") != "fixture" or not isinstance(params, Mapping) or "colour" not in params:
                questions.append(f"fixture colour control unavailable for {setting.role}")
                continue
            field = "params"
            color = str(setting.value).split(":", 1)[1]
            current = params["colour"]
            patch: Mapping[str, Json] = {"type": "set params", "id": target, "params": {**params, "colour": color}}
        else:
            field = "material"
            color = str(setting.value)
            current = obj.get("material")
            patch = {"type": "set material", "id": target, "material": color}
        key = (target, field)
        if key in ops and ops[key] != patch:
            questions.append(f"conflicting {field} directives for {target}")
        ops[key] = patch
        if current == color:
            continue
        if obj.get("locked") is not False or setting.layer == "lock":
            questions.append(f"locked {field} differs for {target}")

    actions: list[Mapping[str, Json]] = []
    fields: dict[str, list[str]] = {}
    if not questions and view.medium != "sound":
        for (target, field), op in sorted(ops.items()):
            if objects[target].get(field) != op[field]:
                actions.append(op)
                fields.setdefault(target, []).append(field)
    plan = ViewPlan(
        direction.digest,
        digest_of(scene),
        view,
        tuple(resolved),
        tuple(questions),
        edit_request(scene, actions, fields, "Apply approved art direction"),
        direction.exclusions,
    )
    return check_view_references(plan, catalogue, scope, decide)


def check_view_references(plan: ViewPlan, catalogue: Sequence[Reference], scope: Scope, decide: Decide) -> ViewPlan:
    """Withhold a view if a previously released reference no longer has the same current receipt."""
    for setting in plan.settings:
        if setting.reference is None:
            continue
        choice = setting.choice
        if (
            choice
            and resolve_reference(catalogue, scope, choice.query, choice.selected, decide, derivative_use=choice.derivative_use) == setting.reference
        ):
            continue
        return replace(
            plan, settings=tuple(s for s in plan.settings if s.reference is None), request=None,
            questions=(*plan.questions, "reference authority changed; prepare the view again"),
        )  # fmt: skip
    return plan


@dataclass(frozen=True, slots=True)
class Observation:
    """A registered product observation with exact subject IDs and inspected values."""

    plan_digest: str
    registration_digest: str
    subjects: frozenset[str]
    values: Mapping[tuple[Channel, str, str], Value]


def compare_view(plan: ViewPlan, observed: Observation, registration_digest: str) -> tuple[str, ...]:
    """Check declared identity and settings. This does not infer a subject from pixels."""
    if (
        observed.plan_digest != plan.digest
        or observed.registration_digest != registration_digest
        or re.fullmatch(r"[a-f0-9]{64}", registration_digest) is None
    ):
        return ("unregistered or stale observation",)
    issues = list(plan.questions)
    if observed.subjects != plan.view.subjects:
        issues.append("subject identities differ")
    for s in plan.settings:
        key = (s.channel, s.role, s.subject or s.target)
        if key not in observed.values:
            issues.append(f"unverified {s.channel}/{s.role}")
        elif observed.values[key] != s.value:
            issues.append(f"inconsistent {s.channel}/{s.role}")
    return tuple(issues)
