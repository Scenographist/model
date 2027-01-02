"""Strict, aggregate-only packets with frozen exposure and custodial split identities."""

from collections.abc import Callable
from dataclasses import dataclass, field
from math import isfinite
from typing import Final

from ...canonical import canonical, digest_of, parse_json
from ...dimensions.schema.number import number
from ...errors import Refusal, need
from ..schema import ExposureContext, read_exposure
from ..schema.wire import HEX, LOCALE, choice, fields, integer, items, text, token

PLAN: Final = "scenographist-model.affect-predictor-plan/v1"
PACKET: Final = "scenographist-model.affect-predictor-cohorts/v1"
QUERY: Final = "scenographist-model.affect-predictor-exposure/v1"
COMPACT = ("enclosureVolume", "illuminance", "soundLevel", "cueDensity")
FEATURES = (*COMPACT, "targetReachability", "dependencyReachability")
UNITS = ("m3", "lx", "dB SPL re 20 uPa", "count/s", "one", "one")
PARTITIONS = ("development", "calibration", "holdout")
ARMS = ("empirical", "ridge", "ordinal", "context", "relational")
ENDPOINTS = ("valence", "arousal", "comfort", "perceived-agency", "immersion", "presence", "belonging", "atmosphere", "soundscape")
MAX_ROWS = 512
MAX_BYTES = 16 * 1024 * 1024
type Authority = Callable[[str, str, str], bool]


def finite(value: object, low: float, high: float) -> float:
    if type(value) not in (int, float) or not isinstance(value, int | float) or not low <= value <= high or not isfinite(value):
        raise Refusal("PREDICTOR_SHAPE", "number exceeds its declared bounds")
    return float(value)


@dataclass(frozen=True, slots=True)
class Plan:
    project: str
    construct: str
    levels: tuple[str, ...]
    instrument: str
    synthetic: bool
    seed: int
    baseline: str
    margin: float
    alpha: float
    max_ece: float
    min_coverage: float
    max_band: float
    min_clusters: int
    min_cohort: int
    sha: str


@dataclass(frozen=True, slots=True)
class Condition:
    exposure: ExposureContext
    locale: str
    context: str
    population: str
    measurements: tuple[float | None, ...]
    feature_sha: str
    feature_protocol: str
    relation_sha: str | None
    sha: str

    def stratum(self) -> tuple[str | None, ...]:
        """Only compare the same presentation, instrument, policy and recruitment context."""
        e = self.exposure
        return (
            self.locale,
            self.context,
            self.population,
            e.modality,
            e.render_profile,
            e.device_profile,
            e.audio_profile,
            e.policy_sha256,
            self.feature_protocol,
            e.instrument.sha256,
            e.instrument.id,
            e.instrument.version,
        )

    def scenario(self) -> tuple[str | None, ...]:
        e = self.exposure
        return e.scenario_id, e.variant_id, str(e.variant_value), e.variant_unit


@dataclass(frozen=True, slots=True)
class Cohort:
    condition: Condition
    family: str = field(repr=False)
    component: str = field(repr=False)
    lineage: tuple[str, ...] = field(repr=False)
    participants: tuple[str, ...] = field(repr=False)
    counts: tuple[int, ...] = field(repr=False)
    rating_sha: str = field(repr=False)


@dataclass(frozen=True, slots=True)
class Packet:
    split: str
    manifest: str
    custody: str
    synthetic: bool
    cohorts: tuple[Cohort, ...] = field(repr=False)
    sha: str


def read_plan(raw: bytes | str) -> Plan:
    value = parse_json(raw, 16 * 1024)
    v = fields(
        value,
        "schema project construct levels instrumentSha256 synthetic seed baseline margin alpha maxCalibrationError "
        "minCoverage maxBand minClusters minCohort",
    )
    need(v["schema"] == PLAN and type(v["synthetic"]) is bool, "PREDICTOR_SHAPE", "unknown preregistration version or evidence class")
    positions = tuple(number(text(i, 64)) for i in items(v["levels"], 3, 7))
    need(positions == tuple(sorted(set(positions))), "PREDICTOR_SHAPE", "response levels must be distinct and ascending")
    levels = tuple(map(str, positions))
    clusters, cohort = integer(v["minClusters"], 12), integer(v["minCohort"], 8)
    need(clusters <= 128 and cohort <= 128, "PREDICTOR_BUDGET", "minimum exceeds the supported evaluation budget")
    need(v["synthetic"] or (clusters >= 20 and cohort >= 15), "PREDICTOR_POWER", "human evidence requires stronger independent support")
    return Plan(
        token(v["project"]), choice(v["construct"], ENDPOINTS), levels, token(v["instrumentSha256"], HEX), v["synthetic"],
        integer(v["seed"]), choice(v["baseline"], ARMS[:-1]), finite(v["margin"], 0.001, 0.2), finite(v["alpha"], 0.05, 0.2),
        finite(v["maxCalibrationError"], 0.01, 0.12), finite(v["minCoverage"], 0.75, 1),
        finite(v["maxBand"], 0.05, 0.6), clusters, cohort, digest_of(value),
    )  # fmt: skip


def read_condition(value: object, plan: Plan) -> Condition:
    v = fields(value, "schema exposure locale context population features featureSha256 featureProtocolSha256 relationSha256")
    need(v["schema"] == QUERY, "PREDICTOR_SHAPE", "unknown aggregate exposure version")
    e = read_exposure(canonical(v["exposure"]))
    need(e.project_id == plan.project and e.instrument.sha256 == plan.instrument, "PREDICTOR_SCOPE", "foreign project or instrument")
    f = fields(v["features"], " ".join(FEATURES))
    bounds = ((0, 1e6), (0, 1e6), (-300, 180), (0, 1000), (0, 1), (0, 1))
    readings = tuple(None if f[k] is None else finite(f[k], *r) for k, r in zip(FEATURES, bounds, strict=True))
    relation = None if v["relationSha256"] is None else token(v["relationSha256"], HEX)
    need((relation is None) == all(x is None for x in readings[len(COMPACT) :]), "PREDICTOR_SHAPE", "relational inputs require their exact source")
    return Condition(
        e, token(v["locale"], LOCALE), token(v["context"]), token(v["population"]), readings,
        token(v["featureSha256"], HEX), token(v["featureProtocolSha256"], HEX), relation, digest_of(dict(v)),
    )  # fmt: skip


def read_packet(raw: bytes | str, plan: Plan, split: str) -> Packet:
    value = parse_json(raw, MAX_BYTES)
    v = fields(value, "schema project split planSha256 manifestSha256 custodySha256 synthetic cohorts")
    need(
        v["schema"] == PACKET and v["project"] == plan.project and v["synthetic"] is plan.synthetic
        and v["split"] == split and v["planSha256"] == plan.sha,
        "PREDICTOR_SCOPE", "packet differs from the frozen preregistration, split or evidence class",
    )  # fmt: skip
    cohorts: list[Cohort] = []
    seen: set[str] = set()
    for item in items(v["cohorts"], 1, MAX_ROWS):
        row = fields(item, "condition family component lineage participants counts ratingSha256")
        condition = read_condition(row["condition"], plan)
        exposure = condition.exposure.digest()
        need(exposure not in seen, "PREDICTOR_LEAKAGE", "duplicate or rekeyed exposure cohort")
        seen.add(exposure)
        lineage = tuple(sorted(token(i, HEX) for i in items(row["lineage"], 1, 8)))
        people = tuple(sorted(token(i, HEX) for i in items(row["participants"], plan.min_cohort, 128)))
        counts = tuple(integer(n) for n in items(row["counts"], len(plan.levels), len(plan.levels)))
        need(len(set(people)) == sum(counts) == len(people), "PREDICTOR_COHORT", "aggregate counts must match distinct eligible participants")
        cohorts.append(
            Cohort(condition, token(row["family"], HEX), token(row["component"], HEX), lineage, people, counts, token(row["ratingSha256"], HEX))
        )
    return Packet(
        split,
        token(v["manifestSha256"], HEX),
        token(v["custodySha256"], HEX),
        plan.synthetic,
        tuple(sorted(cohorts, key=lambda row: row.condition.sha)),
        digest_of(value),
    )


def require(authority: Authority, purpose: str, plan: Plan, subject: str) -> None:
    need(authority(purpose, plan.project, subject) is True, "PREDICTOR_AUTHORITY", "current exact-scope authority is required")
