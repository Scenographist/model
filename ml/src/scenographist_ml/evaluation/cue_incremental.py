"""Opt-in offline reuse of exact cue rule judgments across authorized revisions."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable, Iterator, Mapping
from copy import deepcopy
from dataclasses import dataclass, replace
from types import MappingProxyType
from typing import Any, Literal

from ..canonical import Json, canonical, digest_of, sha256_hex
from ..errors import Refusal, need
from .cue_proposals import MAX_CUES, RuleResult, Scene, _check, _judge, check

type Tag = Literal["cue", "anchor", "object", "point"]
type Dependency = tuple[Tag, str]
type Judgment = dict[str, Json]
type Mode = Literal["cold", "sparse", "dense", "scope-changed", "revision-reversed", "rules-changed", "unindexed"]

DENSE_SHARE = 0.20
POLL_EVERY = 64
END_FIELDS = frozenset({"anchor", "cue", "edge", "sample", "rate", "heardAt", "from", "metresPerSecond"})


@dataclass(frozen=True, slots=True)
class Scope:
    """Identity supplied by trusted intake after it has verified the current grant and evidence."""

    project: str
    scene: str
    revision: int
    scene_sha256: str
    grant_sha256: str
    policy_sha256: str


@dataclass(frozen=True, slots=True)
class _Rules:
    """The inverse dependency graph stores row indices in input order."""

    edges: Mapping[Dependency, tuple[int, ...]]

    @classmethod
    def from_scene(cls, scene: Scene) -> _Rules | None:
        if not _named_zones(scene):
            return None
        edges: defaultdict[Dependency, list[int]] = defaultdict(list)
        for i, rule in enumerate(scene.rules):
            for end in (rule.first, rule.then):
                if not isinstance(end, Mapping) or end.keys() - END_FIELDS or ("anchor" in end) == ("cue" in end):
                    return None
                if "anchor" in end:
                    if not _link(edges, i, "anchor", end["anchor"], scene.anchors):
                        return None
                elif not _link(edges, i, "cue", end["cue"], scene.cues):
                    return None
                if "heardAt" in end and (
                    not _link(edges, i, "object", end.get("from"), scene.objects) or not _link(edges, i, "point", end["heardAt"], scene.points)
                ):
                    return None
        return cls(MappingProxyType({key: tuple(rows) for key, rows in edges.items()}))

    def dirty(self, before: Scene, after: Scene, lost: Mapping[str, str]) -> set[int]:
        anchors = _changed(before.anchors, after.anchors) | lost.keys()
        old_zones, new_zones = _zones(before), _zones(after)
        zones = _changed(old_zones, new_zones) | {zone for zone, a in new_zones.items() if a in anchors}
        cues = _changed(before.cues, after.cues) | {i for i, cue in after.cues.items() if cue.zone in zones}
        dirty: set[int] = set()
        grouped: tuple[tuple[Tag, set[str]], ...] = (
            ("cue", cues),
            ("anchor", anchors),
            ("object", _changed(before.objects, after.objects)),
            ("point", _changed(before.points, after.points)),
        )
        for tag, names in grouped:
            for name in names:
                dirty.update(self.edges.get((tag, name), ()))
        return dirty


def _link(
    edges: defaultdict[Dependency, list[int]],
    index: int,
    tag: Tag,
    name: Any,
    available: Mapping[str, Any],
) -> bool:
    if not isinstance(name, str) or name not in available:
        return False
    edges[tag, name].append(index)
    return True


def _changed(before: Mapping[str, Any], after: Mapping[str, Any]) -> set[str]:
    return {i for i, v in after.items() if v != before.get(i)} | (before.keys() - after.keys())


def _named_zones(scene: Scene) -> bool:
    return all(c.zone is None or isinstance(c.zone, str) for c in scene.cues.values()) and all(
        a.zone is None or isinstance(a.zone, str) for a in scene.anchors.values()
    )


def _zones(scene: Scene) -> dict[str, str]:
    first: dict[str, str] = {}
    for i, a in scene.anchors.items():
        if a.zone is not None:
            first.setdefault(a.zone, i)
    return first


def _plain_json(value: Any) -> bool:
    """Check that the memo key will use only built-in representations of JSON values."""
    kind = type(value)
    if kind is dict:
        return all(type(k) is str and _plain_json(v) for k, v in value.items())
    if kind is list or kind is tuple:
        return all(_plain_json(v) for v in value)
    return value is None or kind in (str, bool, int, float)


def _scene_digest(raw: dict[str, Any], former: Mapping[str, str], fragments: dict[str, str]) -> str:
    """Assemble the same canonical bytes while reusing exact cue and rule row encodings."""

    def record(values: dict[str, Any], selected: str, score: bool = False) -> str:
        fields = []
        for key in sorted(values, key=lambda k: k.encode("utf-16-be", "surrogatepass")):
            value = values[key]
            if score and key == "score" and isinstance(value, dict):
                encoded = record(value, "cues")
            elif key == selected and isinstance(value, list):
                rows = []
                for item in value:
                    if not _plain_json(item):
                        rows.append(canonical(item))
                        continue
                    # Exact built-in representations distinguish e.g. False from 0, and preserve member order.
                    fingerprint = repr(item)
                    text = former.get(fingerprint)
                    if text is None:
                        text = canonical(item)
                    fragments[fingerprint] = text
                    rows.append(text)
                encoded = "[" + ",".join(rows) + "]"
            else:
                encoded = canonical(value)
            fields.append(canonical(key) + ":" + encoded)
        return "{" + ",".join(fields) + "}"

    return sha256_hex(record(raw, "rules", score=True))


@dataclass(frozen=True, slots=True)
class _Snapshot:
    scene: Scene
    graph: _Rules
    before: tuple[Judgment, ...]
    context: tuple[str, ...]
    canonical_rows: Mapping[str, str]


@dataclass(frozen=True, slots=True)
class Evaluation:
    report: dict[str, Json]
    mode: Mode
    before_rules: int
    after_rules: int


class _Interrupted(Exception):
    pass


class _WrongScene(Exception):
    pass


def _verify(s: Scope, current: Callable[[], Scope | None]) -> None:
    need(current() == s, "STALE_CUE_SCOPE", "the scene, revision or permissions no longer cover this check")


class Incremental:
    """A single caller's offline cache. Outputs never call a Product preview or a device."""

    def __init__(self) -> None:
        self._previous: _Snapshot | None = None

    def evaluate(
        self,
        raw_scene: Any,
        request: Any,
        proposal: Any,
        capability: Json,
        *,
        scope: Scope,
        current: Callable[[], Scope | None],
        cancelled: Callable[[], bool] = lambda: False,
    ) -> Evaluation:
        _verify(scope, current)
        previous = self._previous
        context = (scope.grant_sha256, scope.policy_sha256, digest_of(capability))
        compatible = (
            previous is not None
            and previous.context == context
            and (previous.scene.project, previous.scene.id) == (scope.project, scope.scene)
            and previous.scene.revision <= scope.revision
        )
        former = previous.canonical_rows if previous is not None and compatible else {}
        fragments: dict[str, str] = {}
        staged: _Snapshot | None = None
        mode: Mode = "unindexed"
        before_count = after_count = 0

        def stop() -> None:
            if cancelled():
                raise _Interrupted

        def evaluate_rules(scene: Scene, after: Scene, lost: Mapping[str, str]) -> Iterator[RuleResult]:
            nonlocal staged, mode, before_count, after_count
            if (scene.project, scene.id, scene.revision, scene.sha256) != (scope.project, scope.scene, scope.revision, scope.scene_sha256):
                raise _WrongScene
            mode = _mode(previous, scene, context)
            graph = previous.graph if previous is not None and mode == "sparse" else _Rules.from_scene(scene)
            baseline: list[Judgment] = []
            dirty_before, dirty_after = set(), set()
            if graph is None:
                mode = "unindexed"
            elif previous is not None and mode == "sparse":
                dirty_before = graph.dirty(previous.scene, scene, {})
                dirty_after = graph.dirty(scene, after, lost)
                if len(dirty_before | dirty_after) > len(scene.rules) * DENSE_SHARE:
                    mode = "dense"
            reused = mode == "sparse" and previous is not None
            before_count = len(dirty_before) if reused else len(scene.rules)
            after_count = len(dirty_after) if reused else len(scene.rules)
            for i, rule in enumerate(scene.rules):
                if i % POLL_EVERY == 0:
                    stop()
                was = previous.before[i] if previous is not None and reused and i not in dirty_before else _judge(scene, rule, {})
                now = was if reused and i not in dirty_after else _judge(after, rule, lost)
                baseline.append(was)
                yield was, now
            if graph is not None and mode != "dense":
                # The parsed endpoint mappings can refer to caller-owned JSON. Own those before publishing a cache.
                owned_rules = previous.scene.rules if previous is not None and graph is previous.graph else deepcopy(scene.rules)
                owned = replace(scene, rules=owned_rules)
                staged = _Snapshot(owned, graph, tuple(baseline), context, MappingProxyType(fragments))

        try:
            stop()
            if previous is not None and compatible and _many_requested(previous, request):
                mode = "dense"
                report = check(raw_scene, request, proposal, capability)
                counts = report.get("ruleCount")
                total = counts.get("all") if isinstance(counts, Mapping) else None
                if type(total) is int:
                    before_count = after_count = total
            else:
                report = _check(
                    raw_scene,
                    request,
                    proposal,
                    capability,
                    judge_rules=evaluate_rules,
                    scene_digest=lambda raw: _scene_digest(raw, former, fragments),
                )
            stop()
        except _Interrupted:
            raise Refusal("CUE_CHECK_CANCELLED", "the cue check has no result") from None
        except _WrongScene:
            raise Refusal("STALE_CUE_SCOPE", "the checked scene does not match the authorized revision") from None
        actual = report["scene"]
        need(
            not isinstance(actual, Mapping)
            or (actual["projectId"], actual["sceneId"], actual["revision"], actual["sha256"])
            == (scope.project, scope.scene, scope.revision, scope.scene_sha256),
            "STALE_CUE_SCOPE",
            "the checked scene does not match the authorized revision",
        )
        _verify(scope, current)
        if staged is not None and report["verdict"] != "refused":
            # A listed rule may expose the baseline's nested exact residuals. The caller must not be able to mutate it.
            report = deepcopy(report)
            self._previous = staged
        return Evaluation(report, mode, before_count, after_count)


def _many_requested(previous: _Snapshot, request: Any) -> bool:
    """Choose the full path early when the previous index already shows a wide request."""
    wishes = request.get("cues") if isinstance(request, dict) else None
    if not isinstance(wishes, list) or not 1 <= len(wishes) <= MAX_CUES:
        return False
    if len(wishes) <= len(previous.scene.cues) * (DENSE_SHARE / 2):
        return False
    affected: set[int] = set()
    for wish in wishes:
        cue = wish.get("cue") if isinstance(wish, dict) else None
        if isinstance(cue, str):
            affected.update(previous.graph.edges.get(("cue", cue), ()))
    return len(affected) > len(previous.scene.rules) * DENSE_SHARE


def _mode(previous: _Snapshot | None, scene: Scene, context: tuple[str, ...]) -> Mode:
    if previous is None:
        return "cold"
    old = previous.scene
    if previous.context != context or (old.project, old.id, old.per_second, old.frames, old.duration, old.loop) != (
        scene.project,
        scene.id,
        scene.per_second,
        scene.frames,
        scene.duration,
        scene.loop,
    ):
        return "scope-changed"
    if scene.revision < old.revision:
        return "revision-reversed"
    if scene.rules != old.rules or any(
        repr(new.first) != repr(prior.first) or repr(new.then) != repr(prior.then) for new, prior in zip(scene.rules, old.rules, strict=True)
    ):
        return "rules-changed"
    if not _named_zones(scene):
        return "unindexed"
    return "sparse"
