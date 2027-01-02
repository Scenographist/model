"""Consume cue verification receipts and prepare reversible overlay edits."""

from collections.abc import Callable
from dataclasses import dataclass

from ...canonical import Json, canonical, digest_of, parse_json
from ...errors import Refusal, need
from ...evaluation.cue_proposals import REPORT, VERDICTS
from ..schema.wire import HEX, choice, items, token
from .bind import BoundJourney, Context, bind_journey
from .contract import Revision


@dataclass(frozen=True, slots=True)
class CueScope:
    """Trusted receipt binding for the upstream verifier's normalized scene, which has its own digest."""

    revision: Revision
    journey_digest: str
    normalized_scene_digest: str
    rate: int
    report_digest: str


def cue_review(
    journey: BoundJourney,
    raw: bytes | str,
    scope: CueScope,
    *,
    authorize: Callable[[CueScope], bool],
) -> dict[str, Json]:
    """Consume the exact report used by full check and Incremental.evaluate(...).report in #554."""
    journey.current()
    j = journey.journey
    need(
        scope.revision == j.revision and scope.journey_digest == j.digest() and authorize(scope) is True,
        "JOURNEY_CUE_RECEIPT",
        "the cue review is no longer authorized here",
    )
    report = parse_json(raw)
    need(isinstance(report, dict) and report.get("schema") == REPORT, "JOURNEY_CUE_RECEIPT", "unrecognized cue report")
    digest = token(report.get("sha256"), HEX)
    try:
        actual = digest_of({k: v for k, v in report.items() if k != "sha256"})
    except UnicodeEncodeError:
        raise Refusal("JOURNEY_CUE_RECEIPT", "the cue report is not canonical UTF-8") from None
    need(
        digest == scope.report_digest and digest == actual,
        "JOURNEY_CUE_RECEIPT",
        "the cue report bytes do not match the authorized receipt",
    )
    scene = report.get("scene")
    r = j.revision
    need(
        isinstance(scene, dict)
        and (scene.get("projectId"), scene.get("sceneId"), scene.get("revision"), scene.get("sha256"), scene.get("ticksPerSecond"))
        == (r.project, r.scene, r.number, scope.normalized_scene_digest, scope.rate),
        "JOURNEY_CUE_RECEIPT",
        "the normalized cue scene is from another revision or clock",
    )
    verdict = choice(report.get("verdict"), VERDICTS)
    findings = items(report.get("findings"), 0, 4_096)
    if not all(isinstance(entry, dict) for entry in findings):
        raise Refusal("JOURNEY_CUE_RECEIPT", "a cue finding is not readable")
    codes = sorted({token(entry.get("code")) for entry in findings})
    journey.current()
    need(authorize(scope) is True, "JOURNEY_CUE_RECEIPT", "cue review authorization changed")
    return {"schema": "scenographist-model.affect-journey-cue-review/v1", "journeySha256": j.digest(),
            "reportSha256": digest, "verdict": verdict, "findingCodes": codes}  # fmt: skip


@dataclass(frozen=True, slots=True)
class Edit:
    before: BoundJourney
    after: BoundJourney

    def to_json(self) -> dict[str, Json]:
        return {
            "schema": "scenographist-model.affect-journey-edit/v1", "revision": self.before.journey.revision.to_json(),
            "beforeSha256": self.before.journey.digest(), "afterSha256": self.after.journey.digest(),
            "before": self.before.journey.to_json(), "after": self.after.journey.to_json(),
        }  # fmt: skip


def preview_edit(current: BoundJourney, expected: str, replacement: bytes | str, context: Context) -> Edit:
    """Validate a whole replacement and a reversible inverse against one immutable take."""
    current.current()
    old = current.journey
    need(expected == old.digest(), "JOURNEY_EDIT", "the overlay changed before this edit")
    proposed = bind_journey(replacement, context)
    new = proposed.journey
    need((new.id, new.revision, new.score) == (old.id, old.revision, old.score), "JOURNEY_EDIT", "a preview cannot rebind the source take or score")
    current.current()
    proposed.current()
    return Edit(current, proposed)


def undo(current: BoundJourney, edit: Edit, context: Context) -> BoundJourney:
    """Revalidate the original overlay under current source and edit authority."""
    current.current()
    old, applied = edit.before.journey, edit.after.journey
    need(
        current.journey.digest() == applied.digest() and (old.id, old.revision, old.score) == (applied.id, applied.revision, applied.score),
        "JOURNEY_EDIT",
        "this inverse is for another edited overlay or source revision",
    )
    restored = bind_journey(canonical(old.to_json()), context)
    need(restored.journey.digest() == old.digest(), "JOURNEY_EDIT", "the inverse did not preserve the authored overlay")
    current.current()
    return restored
