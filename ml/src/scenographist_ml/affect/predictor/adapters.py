"""Bindings to the incumbent scene features and rights-aware regression allocation."""

from collections import defaultdict, deque
from collections.abc import Callable, Sequence
from typing import Protocol

from ...canonical import Json, canonical, digest_of, parse_json
from ...errors import need
from ..dataset import Dataset
from ..schema import ExposureContext, read_exposure
from ..schema.wire import HEX, fields, integer, items, token
from .contract import COMPACT, UNITS, Packet


class FeatureReport(Protocol):
    @property
    def exposure(self) -> ExposureContext: ...
    def digest(self) -> str: ...
    def to_json(self) -> dict[str, Json]: ...


def measurements(
    report: FeatureReport, exposure: ExposureContext, *, verified: Callable[[ExposureContext, str], bool], synthetic: bool
) -> tuple[dict[str, Json], str]:
    """Take the numerics only from the authorized, exact upstream sensory report."""
    sha = token(report.digest(), HEX)
    body = report.to_json()
    need(report.exposure == exposure and digest_of(body) == sha and verified(exposure, sha) is True,
         "PREDICTOR_FEATURE", "sensory report is stale, unverified or belongs to another exposure")  # fmt: skip
    data = fields(parse_json(canonical(body), 256 * 1024), "schema exposure features")
    need(data["schema"] == "scenographist-model.affect-features/v1" and read_exposure(canonical(data["exposure"])) == exposure,
         "PREDICTOR_FEATURE", "sensory report has the wrong version or wire exposure")  # fmt: skip
    valid = dict(zip(COMPACT, UNITS[: len(COMPACT)], strict=True))
    values: dict[str, Json] = dict.fromkeys(COMPACT)
    seen: set[str] = set()
    for item in items(data["features"], 0, 64):
        v = fields(item, "name unit status value method interval reason source")
        name = token(v["name"])
        if name not in valid:
            continue
        need(name not in seen and v["unit"] == valid[name], "PREDICTOR_FEATURE", "feature repeats or uses a different unit")
        seen.add(name)
        if v["status"] == "known":
            need(isinstance(v["source"], dict) and v["source"].get("synthetic") is synthetic and type(v["value"]) in (int, float)
                 and v["reason"] is None, "PREDICTOR_FEATURE", "feature evidence class, value or provenance differs")  # fmt: skip
            values[name] = v["value"]
        else:
            need(v["status"] == "unknown" and v["value"] is None, "PREDICTOR_FEATURE", "unknown feature has a value")
    need(verified(exposure, sha) is True, "PREDICTOR_FEATURE", "sensory authorization changed during projection")
    return values, sha


def reachable_fraction(nodes: Sequence[str], edges: Sequence[tuple[str, str]], origin: str, targets: Sequence[str]) -> float:
    """Summarize directed route or cue dependency reachability without passing graph IDs to the model."""
    known = set(nodes)
    target = set(targets)
    need(
        1 <= len(known) == len(nodes) <= 128 and 1 <= len(target) == len(targets) <= 64
        and origin in known and target <= known and origin not in target and len(edges) <= 1024,
        "PREDICTOR_RELATION", "relationship view has invalid scope or exceeds its budget",
    )  # fmt: skip
    graph: dict[str, set[str]] = defaultdict(set)
    for start, end in edges:
        need(start in known and end in known and start != end, "PREDICTOR_RELATION", "invalid relationship endpoints")
        graph[start].add(end)
    seen = {origin}
    queue = deque((origin,))
    while queue:
        for member in graph[queue.popleft()] - seen:
            seen.add(member)
            queue.append(member)
    return len(seen & target) / len(target)


def check_synthetic_allocation(dataset: Dataset, packet: Packet) -> None:
    """Verify public-regression scene assignments against the AFF09 manifest and live rights."""
    dataset.check_current()
    body = parse_json(dataset.manifest(custody=bool(dataset.traces)))
    need(
        body["sha256"] == packet.manifest and body["synthetic"] is True and packet.synthetic,
        "PREDICTOR_ALLOCATION",
        "packet does not bind the synthetic manifest",
    )
    by_exposure = {source.entry.exposure.digest(): source.entry for source in dataset.sources}
    expected = "validation" if packet.split == "calibration" else packet.split
    for row in packet.cohorts:
        entry = by_exposure.get(row.condition.exposure.digest())
        need(entry is not None, "PREDICTOR_ALLOCATION", "packet exposure is absent from the source manifest")
        if entry is not None:
            placement = dataset.placements[entry.id]
            need(
                placement.partition == expected
                and row.family == digest_of(entry.family)
                and row.component == placement.component
                and entry.source in row.lineage,
                "PREDICTOR_ALLOCATION",
                "packet assignment differs from the reserved scene, family or source",
            )
    dataset.check_current()


class RatingsReport(Protocol):
    def json(self) -> dict[str, Json]: ...


def ordinal_counts(
    report: RatingsReport,
    *,
    exposure: ExposureContext,
    construct: str,
    occasion: str,
    locale: str,
    levels: tuple[str, ...],
    minimum: int,
    synthetic: bool,
    verified: Callable[[ExposureContext, str], bool],
) -> tuple[tuple[int, ...], str] | None:
    """Project an eligible, unsuppressed AFF07 distribution without retaining its raw ratings."""
    v = fields(
        report.json(),
        "schema protocolSha256 instrument synthetic humanCount primaryConstruct minCohort withdrawn cells paired sha256",
    )
    sha = token(v["sha256"], HEX)
    need(
        v["schema"] == "scenographist-model.affect-study-ratings/v1"
        and v["instrument"] == exposure.instrument.to_json()
        and v["synthetic"] is synthetic
        and (not synthetic or (type(v["humanCount"]) is int and v["humanCount"] == 0))
        and sha == digest_of({k: x for k, x in v.items() if k != "sha256"})
        and verified(exposure, sha) is True,
        "PREDICTOR_RATINGS",
        "ratings report, scope or custody verification differs",
    )
    subset = []
    for cell in items(v["cells"], 0, 4096):
        c = fields(
            cell,
            "exposure occasion locale construct scale status independentParticipants missingness "
            "distribution median iqr uncertainty uncertaintyStatus",
        )
        if (c["construct"], c["occasion"], c["locale"]) == (construct, occasion, locale) and c["exposure"] == exposure.to_json():
            subset.append(c)
    need(len(subset) <= 1, "PREDICTOR_RATINGS", "the exposure has ambiguous aggregate cells")
    if not subset or (selected := subset[0])["status"] != "available" or selected["distribution"] is None:
        return None
    distribution = [fields(row, "value participants") for row in items(selected["distribution"], 0, 64)]
    need(tuple(row["value"] for row in distribution) == levels, "PREDICTOR_RATINGS", "the aggregate scale differs from the preregistration")
    counts = tuple(integer(row["participants"]) for row in distribution)
    need(
        sum(counts) == selected["independentParticipants"] and sum(counts) >= minimum,
        "PREDICTOR_RATINGS",
        "insufficient or inconsistent independent respondents",
    )
    need(verified(exposure, sha) is True and report.json().get("sha256") == sha, "PREDICTOR_RATINGS", "cohort evidence changed during projection")
    return counts, digest_of([sha, selected])
