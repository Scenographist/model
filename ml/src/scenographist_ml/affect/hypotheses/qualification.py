"""Public synthetic routing evidence for the existing specialist portfolio."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from ...canonical import Json, digest_of
from ...errors import Refusal, need
from ...qualification.portfolio.report import REPORT as BASE_PORTFOLIO
from ..schema.wire import HEX, token
from .assistant import REPORT, ROLE

QUALIFICATION = "scenographist-model.affect-routing-qualification/v1"
EXTENSION = "scenographist-model.affect-portfolio-extension/v1"
ARMS = ("deterministic", "retrieval", "specialist")


@dataclass(frozen=True, slots=True)
class Case:
    id: str
    domain: str
    preferred: str
    report: Mapping[str, Json]


def qualify(cases: Sequence[Case], *, fixtures: str, oracle: str) -> dict[str, Json]:
    """Compare rankings against separate fixed fixture answers. This admits no model."""
    need(24 <= len(cases) <= 64 and len({case.id for case in cases}) == len(cases), "CONCEPT_QUALIFICATION", "require distinct benchmark cases")
    count = {name: {"top1": 0, "top2": 0} for name in ARMS}
    domains = set()
    rows: list[Json] = []
    failed: list[str] = []
    for case in sorted(cases, key=lambda x: x.id):
        result = case.report
        need(
            result.get("schema") == REPORT
            and result.get("fixture") is True
            and result.get("sha256") == digest_of({key: value for key, value in result.items() if key != "sha256"}),
            "CONCEPT_QUALIFICATION",
            "a benchmark result is not the exact synthetic assistant report",
        )
        domains.add(token(case.domain))
        routing = result.get("routing")
        outcomes: dict[str, Json] = {}
        specialist_first = False
        for arm in ARMS:
            order = routing.get(arm, ()) if isinstance(routing, Mapping) else ()
            if not isinstance(order, list | tuple) or len(order) > 24:
                raise Refusal("CONCEPT_QUALIFICATION", "a ranking is out of bounds")
            first = bool(order and order[0] == case.preferred)
            near = case.preferred in order[:2]
            count[arm]["top1"] += int(first)
            count[arm]["top2"] += int(near)
            outcomes[arm] = {"first": order[0] if order else None, "matchesFirst": first, "matchesTopTwo": near}
            if arm == "specialist":
                specialist_first = first
        if not specialist_first:
            failed.append(case.id)
        rows.append(
            {"id": token(case.id), "domain": case.domain, "reference": token(case.preferred), "reportSha256": result["sha256"], "arms": outcomes}
        )
    need(len(domains) >= 6, "CONCEPT_QUALIFICATION", "the fixture portfolio lacks venue coverage")
    body: dict[str, Json] = {
        "schema": QUALIFICATION,
        "role": ROLE.id,
        "fixtureSha256": token(fixtures, HEX),
        "oracleSha256": token(oracle, HEX),
        "synthetic": True,
        "cases": len(cases),
        "domains": sorted(domains),
        "comparisons": count,
        "specialistFirstDisagreements": failed,
        "rows": rows,
        "localModel": {"state": "blocked", "reason": "NO_ADMITTED_SPECIALIST", "samples": 0},
        "independentlyQualified": False,
    }
    return {**body, "sha256": digest_of(body)}


def portfolio_extension(incumbent: Mapping[str, Json], qualification: Mapping[str, Json]) -> dict[str, Json]:
    """Attach the specialist receipt as a sidecar to the incumbent fixed-schema portfolio."""
    base = {key: value for key, value in incumbent.items() if key != "digest"}
    body_of_work = {key: value for key, value in qualification.items() if key != "sha256"}
    need(
        incumbent.get("schema") == BASE_PORTFOLIO
        and incumbent.get("digest") == digest_of(base)
        and qualification.get("schema") == QUALIFICATION
        and qualification.get("sha256") == digest_of(body_of_work)
        and qualification.get("role") == ROLE.id
        and qualification.get("synthetic") is True
        and qualification.get("independentlyQualified") is False,
        "CONCEPT_QUALIFICATION",
        "the portfolio and synthetic fixture evidence do not bind",
    )
    body: dict[str, Json] = {
        "schema": EXTENSION, "basePortfolioSha256": incumbent["digest"], "qualificationSha256": qualification["sha256"],
        "role": {"id": ROLE.id, "family": ROLE.family, "candidateKinds": ROLE.candidate_kinds,
                 "fallback": ROLE.fallback, "eligibleServing": False, "reason": "NO_ADMITTED_SPECIALIST"},
    }  # fmt: skip
    return {**body, "sha256": digest_of(body)}
