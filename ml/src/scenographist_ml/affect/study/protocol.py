"""Preregistered study design, scoped to existing affect exposure bindings."""

from collections import defaultdict
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from fractions import Fraction

from ...canonical import Json, digest_of, parse_json
from ...dimensions.schema.number import number
from ...errors import Refusal, need
from ..consent import MIN_COHORT, Prompt
from ..schema import ExposureBinding, InstrumentRef
from ..schema.records import RATINGS, _scale
from ..schema.wire import HEX, LOCALE, choice, fields, integer, items, text, token

PROTOCOL = "scenographist-model.affect-study-protocol/v1"
OCCASIONS = ("baseline", "segment", "end")
MAX_BLOCK = 128
MAX_BLOCKS = 24


@dataclass(frozen=True, slots=True)
class Arm:
    condition: str
    source: str
    neutral: bool
    exposures: tuple[tuple[str, ExposureBinding], ...]

    def binding(self, occasion: str) -> ExposureBinding:
        return next(binding for name, binding in self.exposures if name == occasion)

    def wire(self) -> dict[str, Json]:
        return {
            "condition": self.condition,
            "source": self.source,
            "neutral": self.neutral,
            "exposures": {name: binding.context.digest() for name, binding in self.exposures},
        }


@dataclass(frozen=True, slots=True)
class Block:
    id: str
    family: str
    planned: int
    fallback_for: str | None
    arms: tuple[Arm, ...]

    @property
    def modality(self) -> str:
        return self.arms[0].binding("segment").context.modality

    def wire(self) -> dict[str, Json]:
        return {
            "id": self.id, "family": self.family, "planned": self.planned,
            "fallbackFor": self.fallback_for, "arms": [arm.wire() for arm in self.arms],
        }  # fmt: skip


@dataclass(frozen=True, slots=True)
class Analysis:
    primary_construct: str
    reference: str
    comparison: str
    primary_occasion: str
    direction: str
    question: str
    hypothesis: str
    estimand: str
    sample_size_basis: str
    missingness: str
    confounds: str
    exclusions: str
    max_missing: Fraction
    min_cohort: int
    bootstrap_rounds: int

    def wire(self) -> dict[str, Json]:
        return {
            "primaryConstruct": self.primary_construct, "reference": self.reference, "comparison": self.comparison,
            "primaryOccasion": self.primary_occasion, "direction": self.direction, "question": self.question,
            "hypothesis": self.hypothesis, "estimand": self.estimand,
            "sampleSizeBasis": self.sample_size_basis, "missingness": self.missingness, "confounds": self.confounds,
            "exclusions": self.exclusions, "maxMissing": str(self.max_missing), "minCohort": self.min_cohort,
            "bootstrapRounds": self.bootstrap_rounds,
        }  # fmt: skip


@dataclass(frozen=True, slots=True)
class Protocol:
    id: str
    instrument: InstrumentRef
    rights_sha256: str
    evidence_sha256: str
    locales: tuple[str, ...]
    min_age: int
    collect_until_ms: int
    retain_until_ms: int
    break_ms: int
    prompts: tuple[Prompt, ...]
    blocks: tuple[Block, ...]
    analysis: Analysis

    @property
    def project_id(self) -> str:
        return self.blocks[0].arms[0].binding("segment").context.project_id

    def wire(self) -> dict[str, Json]:
        return {
            "schema": PROTOCOL, "synthetic": True, "id": self.id, "instrument": self.instrument.to_json(),
            "rightsSha256": self.rights_sha256, "evidenceSha256": self.evidence_sha256, "locales": self.locales,
            "minAge": self.min_age, "collectUntilMs": self.collect_until_ms, "retainUntilMs": self.retain_until_ms, "breakMs": self.break_ms,
            "prompts": [p.to_json() for p in self.prompts], "blocks": [block.wire() for block in self.blocks],
            "analysis": self.analysis.wire(),
        }  # fmt: skip

    def digest(self) -> str:
        return digest_of(self.wire())


type AuthorizeProtocol = Callable[[Protocol], bool]


def _arm(value: object, accepted: Mapping[str, ExposureBinding], instrument: InstrumentRef) -> Arm:
    data = fields(value, "condition source neutral exposures")
    need(type(data["neutral"]) is bool, "STUDY_DESIGN", "declare the neutral reference explicitly")
    need(isinstance(data["exposures"], dict), "STUDY_DESIGN", "exposure occasions must be named")
    times = tuple(o for o in OCCASIONS if o in data["exposures"])
    need(times in (OCCASIONS, OCCASIONS[1:]) and set(times) == data["exposures"].keys(), "STUDY_DESIGN", "segment and end are required")
    contexts = []
    for occurrence in times:
        digest = token(data["exposures"][occurrence], HEX)
        binding = accepted.get(digest)
        if binding is None:
            raise Refusal("STUDY_EXPOSURE", "exposure lacks an authorized binding")
        context = binding.context
        need(context.digest() == digest and context.instrument == instrument, "STUDY_EXPOSURE", "incorrect frozen exposure or instrument")
        contexts.append((occurrence, binding))
    first = contexts[0][1].context
    need(
        all(
            (c.project_id, c.scene_id, c.revision, c.take_id, c.take_sha256, c.graph_sha256, c.policy_sha256, c.route_id, c.clock_id,
             c.scenario_id, c.modality, c.render_profile, c.device_profile, c.audio_profile) ==
            (first.project_id, first.scene_id, first.revision, first.take_id, first.take_sha256, first.graph_sha256, first.policy_sha256,
             first.route_id, first.clock_id, first.scenario_id, first.modality, first.render_profile, first.device_profile, first.audio_profile)
            for _, binding in contexts if (c := binding.context) is not None
        )
        and all(left.context.end <= right.context.start for (_, left), (_, right) in zip(contexts, contexts[1:], strict=False)),
        "STUDY_EXPOSURE",
        "occasions must be in order on one frozen presentation",
    )  # fmt: skip
    return Arm(token(data["condition"]), token(data["source"]), data["neutral"], tuple(contexts))


def _controlled(arm: Arm) -> tuple[object, ...]:
    return tuple(
        (name, c.project_id, c.scene_id, c.policy_sha256, c.route_id, c.station_id, c.room_id, c.clock_id,
         c.start, c.end, c.modality, c.render_profile, c.device_profile, c.audio_profile)
        for name, binding in arm.exposures if (c := binding.context) is not None
    )  # fmt: skip


def _block(value: object, accepted: Mapping[str, ExposureBinding], instrument: InstrumentRef) -> Block:
    data = fields(value, "id family planned fallbackFor arms")
    arms = tuple(sorted((_arm(a, accepted, instrument) for a in items(data["arms"], 3, 6)), key=lambda a: a.condition))
    need(
        len({arm.condition for arm in arms}) == len(arms)
        and sum(arm.neutral for arm in arms) == 1
        and len({arm.binding("segment").context.digest() for arm in arms}) == len(arms),
        "STUDY_DESIGN",
        "each block needs distinct frozen conditions and one neutral reference",
    )
    need(
        all(_controlled(arm) == _controlled(arms[0]) for arm in arms),
        "STUDY_CONFOUND",
        "match timing, route, audio, render and device within each block",
    )
    if arms[0].exposures[0][0] == "baseline":
        baselines = [arm.binding("baseline").context for arm in arms]
        need(
            len({(c.take_sha256, c.variant_id, c.variant_value, c.variant_unit) for c in baselines}) == 1,
            "STUDY_CONFOUND",
            "the optional baseline must have the same frozen reference throughout the block",
        )
    planned = integer(data["planned"], 1)
    need(planned <= MAX_BLOCK, "STUDY_LIMIT", "assignment block is too large")
    return Block(token(data["id"]), token(data["family"]), planned, None if data["fallbackFor"] is None else token(data["fallbackFor"]), arms)


def _analysis(value: object) -> Analysis:
    a = fields(
        value,
        "primaryConstruct reference comparison primaryOccasion direction question hypothesis estimand sampleSizeBasis "
        "missingness confounds exclusions maxMissing minCohort bootstrapRounds",
    )
    max_missing = number(a["maxMissing"])
    minimum, rounds = integer(a["minCohort"], MIN_COHORT), integer(a["bootstrapRounds"], 200)
    need(0 <= max_missing <= Fraction(1, 2) and minimum <= MAX_BLOCK and rounds <= 4000, "STUDY_ANALYSIS", "unsafe prespecified analysis limits")
    return Analysis(
        choice(a["primaryConstruct"], RATINGS), token(a["reference"]), token(a["comparison"]), choice(a["primaryOccasion"], OCCASIONS),
        choice(a["direction"], ("increase", "decrease", "two-sided")), text(a["question"]), text(a["hypothesis"]), text(a["estimand"]),
        text(a["sampleSizeBasis"]),
        text(a["missingness"]), text(a["confounds"]), text(a["exclusions"]), max_missing, minimum, rounds,
    )  # fmt: skip


def read_protocol(raw: bytes | str, *, accepted: Mapping[str, ExposureBinding], authorize: AuthorizeProtocol) -> Protocol:
    """Load a frozen synthetic protocol under current instrument rights and evidence authority."""
    p = fields(
        parse_json(raw, 192 * 1024),
        "schema synthetic id instrument rightsSha256 evidenceSha256 locales minAge collectUntilMs retainUntilMs breakMs prompts blocks analysis",
    )
    need(p["schema"] == PROTOCOL and p["synthetic"] is True, "STUDY_LIVE_BLOCKED", "this implementation only opens synthetic studies")
    instrument_raw = fields(p["instrument"], "id version sha256")
    instrument = InstrumentRef(token(instrument_raw["id"]), token(instrument_raw["version"]), token(instrument_raw["sha256"], HEX))
    analysis = _analysis(p["analysis"])
    prompts = []
    for item in items(p["prompts"], 1, 24):
        row = fields(item, "construct scale")
        construct = choice(row["construct"], RATINGS)
        prompts.append(Prompt(construct, _scale(row["scale"], construct)))
    need(len({point.construct for point in prompts}) == len(prompts), "STUDY_DESIGN", "preregister each construct once")
    need(
        analysis.primary_construct in {prompt.construct for prompt in prompts if prompt.scale is not None}
        and analysis.reference != analysis.comparison,
        "STUDY_ANALYSIS",
        "the primary endpoint must have a numeric instrument and distinct arms",
    )
    blocks = tuple(sorted((_block(value, accepted, instrument) for value in items(p["blocks"], 1, MAX_BLOCKS)), key=lambda b: b.id))
    _check_blocks(blocks, analysis)
    locales = tuple(sorted(token(value, LOCALE) for value in items(p["locales"], 1, 12)))
    age, ends, retain, rest = integer(p["minAge"], 18), integer(p["collectUntilMs"], 1), integer(p["retainUntilMs"], 1), integer(p["breakMs"], 1)
    need(age <= 120 and ends < retain and rest <= 15 * 60 * 1000 and len(set(locales)) == len(locales), "STUDY_DESIGN", "invalid study bounds")
    report_cells = {(binding.context.digest(), occasion) for block in blocks for arm in block.arms for occasion, binding in arm.exposures}
    need(len(report_cells) * len(locales) * len(prompts) <= 3072, "STUDY_LIMIT", "too many prespecified report cells")
    protocol = Protocol(
        token(p["id"]),
        instrument,
        token(p["rightsSha256"], HEX),
        token(p["evidenceSha256"], HEX),
        locales,
        age,
        ends,
        retain,
        rest,
        tuple(sorted(prompts, key=lambda prompt: prompt.construct)),
        blocks,
        analysis,
    )
    need(authorize(protocol) is True, "STUDY_AUTHORITY", "instrument rights or protocol evidence is unavailable")
    return protocol


def _check_blocks(blocks: tuple[Block, ...], analysis: Analysis) -> None:
    need(
        sum(block.planned for block in blocks) <= 192
        and sum(block.planned * sum(len(arm.exposures) for arm in block.arms) for block in blocks) <= 3072,
        "STUDY_LIMIT",
        "the synthetic ledger bounds all planned assessments",
    )
    by_id = {block.id: block for block in blocks}
    need(len(by_id) == len(blocks), "STUDY_DESIGN", "duplicate randomized block")
    scene_families: dict[tuple[str, str], set[str]] = defaultdict(set)
    projects = set()
    for block in blocks:
        anchor = block.arms[0].binding("segment").context
        projects.add((anchor.project_id, anchor.policy_sha256))
        scene_families[anchor.project_id, anchor.scene_id].add(block.family)
        arms = {arm.condition: arm for arm in block.arms}
        need(
            {analysis.reference, analysis.comparison} <= arms.keys()
            and arms[analysis.reference].neutral
            and all(analysis.primary_occasion in dict(arm.exposures) for arm in block.arms),
            "STUDY_ANALYSIS",
            "each block must support the prespecified neutral contrast",
        )
        if block.fallback_for is not None:
            parent = by_id.get(block.fallback_for)
            need(
                parent is not None
                and block.modality == "desktop"
                and parent.modality != "desktop"
                and parent.family == block.family
                and set(arms) == {a.condition for a in parent.arms}
                and parent.arms[0].binding("segment").context.scene_id == anchor.scene_id,
                "STUDY_DESIGN",
                "a desktop fallback must be a separate matched block for the same scene",
            )
    need(
        len(projects) == 1 and all(len(families) == 1 for families in scene_families.values()),
        "STUDY_SCOPE",
        "one project and policy, with one family per scene",
    )
    need(
        all(block.modality not in ("VR", "AR") or any(child.fallback_for == block.id for child in blocks) for block in blocks),
        "STUDY_DESIGN",
        "XR blocks require a predeclared desktop alternative",
    )
