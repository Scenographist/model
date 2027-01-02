"""Generate and compare checked creative concepts without estimating anyone's feelings."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Final

from ...canonical import Json, digest_of
from ...errors import Refusal, need
from ...qualification.portfolio.report import Role
from ...retrieval.rerank import OverlapScorer, rerank
from ..schema import ExposureContext
from ..schema.wire import token
from .brief import QUESTIONS, Brief, read_brief
from .evidence import FeatureCheck, Features, Retrieve, compare_features, evidence_for, readings
from .preview import Checked, Context, Control, Editorial, Presentation, Preview, candidate, preflight

REPORT: Final = "scenographist-model.affect-concepts/v1"
ROLE = Role("affect-experience-concepts", "creative", None, (), "manual-brief")
MAX_RETURN: Final = 4

_PRIORITIES = {
    "calm": ("quiet-layer", "lower-contrast", "slow-dwell", "non-headset", "open-sightline"),
    "wonder": ("staged-reveal", "open-sightline", "texture", "small-discovery"),
    "awe": ("open-sightline", "staged-reveal", "raise-contrast", "threshold"),
    "playfulness": ("visitor-choice", "small-discovery", "texture", "raise-contrast", "non-headset"),
    "tension": ("threshold", "staged-reveal", "raise-contrast", "slow-dwell"),
    "curiosity": ("small-discovery", "visitor-choice", "staged-reveal", "threshold", "open-sightline"),
}
_ALTERNATE = {
    "quiet-layer": "A quieter presentation may make mechanical room noise more noticeable.",
    "lower-contrast": "Less contrast may reduce legibility under different lighting or display settings.",
    "slow-dwell": "Extra dwell time can feel sparse when there is little to inspect.",
    "non-headset": "A desktop preview changes scale cues and the sense of movement.",
    "open-sightline": "An open view can expose backstage and service activity.",
    "staged-reveal": "A later reveal can reduce orientation and make a threshold harder to read.",
    "texture": "Surface appearance varies with illumination, angle and the display profile.",
    "small-discovery": "Subtle details may be missed when the room is busy or time is short.",
    "raise-contrast": "Higher contrast can obscure detail in darker areas and change across contexts.",
    "threshold": "An emphatic threshold can interrupt circulation if the approach is unclear.",
    "visitor-choice": "Extra choices can add reading time and leave the first action unclear.",
}
# These are readable routing tags for the incumbent overlap scorer, not evidence.
_DESCRIPTORS = {
    "quiet-layer": "calm quiet sound audio low level reflection",
    "lower-contrast": "calm contrast light color soft",
    "slow-dwell": "calm reflection tension dwell narrative",
    "non-headset": "desktop access calm curiosity playfulness movement",
    "open-sightline": "wonder awe architecture geometry orientation wide view",
    "staged-reveal": "wonder awe tension curiosity narrative reveal",
    "texture": "material color wonder playfulness tactile",
    "small-discovery": "curiosity wonder playfulness narrative detail",
    "raise-contrast": "awe tension playfulness color light contrast",
    "threshold": "tension awe curiosity architecture threshold movement",
    "visitor-choice": "curiosity playfulness interaction choice path",
}


@dataclass(frozen=True, slots=True)
class Evidence:
    """Trusted, live provider ports. Applicability tags are approved separately by the operator."""

    context: str
    population: str
    research_terms: Mapping[str, tuple[str, str]] = field(default_factory=dict)
    retrieve: Retrieve | None = None
    features: Features | None = None
    feature_authority: FeatureCheck = lambda *_: False
    construct_terms: Mapping[str, str] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class _Concept:
    control: Control
    preview: Preview
    research: tuple[dict[str, Json], ...]
    deltas: tuple[Json, ...]

    def wire(self, brief: Brief) -> dict[str, Json]:
        hints = [intent.id for intent in brief.intentions if self.control.approach in _PRIORITIES[intent.id]]
        warnings = ["visitor-outcome-unmeasured", "context-dependent-interpretation"]
        if any(result["status"] == "untested-hypothesis" for result in self.research):
            warnings.append("no-applicable-admitted-research")
        if any(result["status"] == "conflicting-evidence" for result in self.research):
            warnings.append("research-conflict")
        if any(isinstance(delta, dict) and delta.get("status") == "unknown" for delta in self.deltas):
            warnings.append("environmental-effect-unresolved")
        return {
            "id": self.control.id, "channel": self.control.channel, "approach": self.control.approach,
            "authoredIntentions": [i.id for i in brief.intentions], "designAlignment": hints,
            "preview": self.preview.wire(), "research": self.research, "environmentalDeltas": self.deltas,
            "uncertainty": warnings, "alternativeInterpretation": _ALTERNATE[self.control.approach],
            "accessOptions": self.preview.access, "engineering": ["frozen-take", "planner-hard-checks", "existing-journey-scope", "review-required"],
        }  # fmt: skip


def _weight(concept: _Concept, brief: Brief) -> int:
    rank = 0
    approach = concept.control.approach
    for goal in brief.intentions:
        priorities = _PRIORITIES[goal.id]
        if approach in priorities:
            rank += (len(priorities) - priorities.index(approach)) * goal.priority
    return rank


def _order(concepts: Sequence[_Concept], checked: Checked, brief: Brief) -> tuple[list[_Concept], dict[str, Json]]:
    pool = sorted(concepts, key=lambda idea: (-_weight(idea, brief), idea.control.id))
    selected = [pool[0]]
    diverse = next((idea for idea in pool[1:] if idea.control.channel != pool[0].control.channel), None)
    if diverse is not None:
        selected.append(diverse)
    if all(idea.preview.after_exposure.modality in ("VR", "AR") for idea in selected):
        accessible = next((idea for idea in pool if idea.preview.after_exposure.modality not in ("VR", "AR")), None)
        need(accessible is not None, "CONCEPT_ACCESS", "an immersive design requires an authorized non-headset alternative")
        if accessible is not None and accessible not in selected:
            selected.append(accessible)
    selected.extend(idea for idea in pool if idea not in selected)
    c = checked.context
    descriptors = [_DESCRIPTORS[concept.control.approach] + " " + concept.control.channel for concept in concepts]
    query = " ".join([*(i.id for i in brief.intentions), *brief.channels])
    result = rerank(
        OverlapScorer(),
        query,
        descriptors,
        project=c.planner.project,
        epoch=c.planner.epoch,
        now_ms=c.outside.now_ms,
        top=len(concepts),
        rows=len(concepts),
        check=checked.current,
    )
    return selected, {
        "role": ROLE.id,
        "model": None,
        "deterministic": [concept.control.id for concept in concepts],
        "retrieval": [concepts[i].control.id for i in result.order],
        "specialist": [concept.control.id for concept in selected],
    }


def _report(
    brief: Brief | None,
    *,
    status: str,
    reason: str | None = None,
    questions: Sequence[str] = (),
    baseline: Json = None,
    alternatives: Sequence[Json] = (),
    routing: Json = None,
    rejected: Sequence[Json] = (),
) -> dict[str, Json]:
    body: dict[str, Json] = {
        "schema": REPORT,
        "status": status,
        "reason": reason,
        "proposalOnly": True,
        "briefSha256": brief.digest() if brief is not None else None,
        "fixture": brief.fixture if brief is not None else None,
        "questions": [{"field": key, "question": QUESTIONS[key]} for key in questions],
        "unchanged": baseline,
        "alternatives": alternatives,
        "routing": routing,
        "excluded": rejected,
    }
    return {**body, "sha256": digest_of(body)}


def generate(raw: bytes | str, context: Context, evidence: Evidence) -> dict[str, Json]:
    """Return two or more editable concepts or focused clarification. No external writes."""
    brief = None
    try:
        try:
            brief = read_brief(raw)
        except Refusal as fault:
            question = {"CONCEPT_LOCALE": "locale", "CONCEPT_INTENTION": "intention", "CONCEPT_SCALE": "scale"}.get(fault.code)
            if question is not None:
                return _report(None, status="clarify", reason=fault.code, questions=(question,))
            raise
        if missing := brief.missing():
            return _report(brief, status="clarify", questions=missing)
        need(brief.context == token(evidence.context), "CONCEPT_EVIDENCE", "the reviewed research context does not match the brief")
        checked = Checked(context, brief.digest(), brief.scale)
        baseline = preflight(checked)
        baseline_wire = {**baseline.wire(), "id": "unchanged", "status": "preflight-passed", "accessOptions": baseline.access}
        alternatives: list[_Concept] = []
        rejected: list[Json] = []
        citations: list[tuple[Control, str, dict[str, Json]]] = []
        features: set[tuple[ExposureContext, str | None, str]] = set()
        seen: set[tuple[str, str]] = set()

        def authority(scope: ExposureContext, preview: str | None, report: str) -> bool:
            if evidence.feature_authority(scope, preview, report) is not True:
                return False
            features.add((scope, preview, report))
            return True

        def research(option: Control, intention: str) -> dict[str, Json]:
            terms = evidence.research_terms.get(option.id)
            if terms is None or (isinstance(option, Presentation) and option.selection.exposure.modality != context.present.exposure.modality):
                return {"status": "untested-hypothesis", "scope": None, "citations": []}
            return evidence_for(
                evidence.retrieve,
                channel=option.channel,
                population=token(evidence.population),
                context=evidence.context,
                medium=context.present.exposure.modality.lower(),
                exposure=token(terms[0]),
                comparator=token(terms[1]),
                intention=token(evidence.construct_terms.get(intention, intention)),
                fixture=brief.fixture,
            )

        for option in sorted(context.controls, key=lambda x: x.id):
            if option.channel not in brief.channels:
                continue
            try:
                preview = candidate(checked, option, brief.preferences)
            except Refusal as fault:
                if fault.code in {"CONCEPT_REVISION", "CONCEPT_AUTHORITY", "CONCEPT_BUDGET", "JOURNEY_RIGHTS"}:
                    raise
                rejected.append({"id": option.id, "reason": fault.code})
                continue
            identity = (preview.before, preview.after)
            if identity in seen:
                rejected.append({"id": option.id, "reason": "duplicate-preview"})
                continue
            seen.add(identity)
            first = readings(
                evidence.features, authority, scope=context.present.exposure, preview=None, channel=option.channel, fixture=brief.fixture
            )
            second = readings(
                evidence.features, authority, scope=preview.after_exposure, preview=preview.digest(), channel=option.channel, fixture=brief.fixture
            )
            physical = tuple(compare_features(first, second, option.channel)) + preview.physical
            refs = tuple(research(option, intent.id) for intent in brief.intentions)
            citations.extend((option, intent.id, result) for intent, result in zip(brief.intentions, refs, strict=True))
            alternatives.append(_Concept(option, preview, refs, physical))
        checked.current()
        if len(alternatives) < 2:
            reasons = {str(r["reason"]) for r in rejected if isinstance(r, dict)}
            field = (
                "constraint"
                if "CONCEPT_CONSTRAINT" in reasons
                else ("access" if any("ACCESS" in r or "STROBING" in r for r in reasons) else "alternatives")
            )
            return _report(brief, status="clarify", questions=(field,), baseline=baseline_wire, rejected=rejected)
        ranked, routing = _order(alternatives, checked, brief)
        retained = ranked[:MAX_RETURN]
        final = tuple(idea.wire(brief) for idea in retained)
        for idea in retained:
            control = idea.control
            selection = control.selection if isinstance(control, Presentation) else context.present
            checked.selection(selection, brief.preferences)
            checked.preflight_story(
                selection,
                idea.preview.after,
                isinstance(control, Editorial) or (isinstance(control, Presentation) and control.channel in ("narrative", "interaction")),
            )
        for option, intention, prior in citations:
            need(research(option, intention) == prior, "CONCEPT_EVIDENCE", "an admitted citation changed during the preview")
        # A report must still be authorized for its exact preview, including rechecks after ranking.
        need(
            all(evidence.feature_authority(scope, preview, sha) is True for scope, preview, sha in features),
            "CONCEPT_FEATURE",
            "a verified feature was withdrawn",
        )
        checked.current()
        return _report(brief, status="preview", baseline=baseline_wire, alternatives=final, routing=routing, rejected=rejected)
    except Refusal as fault:
        if fault.code == "CONCEPT_UNCHANGED":
            return _report(
                brief, status="clarify", reason=fault.code, questions=("constraint",), baseline={"kind": "unchanged", "status": "preflight-refused"}
            )
        if fault.code in ("CONCEPT_ACCESS", "CONCEPT_NO_STROBING"):
            return _report(brief, status="clarify", reason=fault.code, questions=("access",))
        return _report(brief, status="refused", reason=fault.code)
