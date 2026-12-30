"""Reconcile current runtime metadata with a held-out synthetic role matrix."""

import re
from dataclasses import dataclass
from typing import Any

from ...canonical import digest_of
from ...errors import need
from ...retrieval.rerank import OverlapScorer, rerank

OBSERVATION = "sceno.model.portfolio-observation/v1"
CASES = "sceno.model.portfolio-cases/v1"
CASES_DIGEST = "3eeb61e8ddbaa4229d774d25c862cd4c12a6fb886c7dfc139c79c424c318452d"
REPORT = "sceno.model.specialist-portfolio/v1"


@dataclass(frozen=True)
class Role:
    id: str
    family: str
    registry_role: str | None
    candidate_kinds: tuple[str, ...]
    fallback: str


ROLES = (
    Role("code-architecture", "engineering", "code", ("chat",), "manual-code-review"),
    Role("grounded-language", "engineering", "long-context", ("chat",), "cite-reviewed-sources"),
    Role("embedding", "retrieval", "embedding", ("embedding",), "hash-encoder"),
    Role("reranking", "retrieval", "reranking", ("reranker",), "overlap-scorer"),
    Role("geometry", "spatial", "spatial-math", ("chat",), "native-check-required"),
    Role("scene-ranking", "spatial", "spatial-math", ("reranker",), "native-check-required"),
    Role("visual-reasoning", "spatial", "visual-reasoning", ("chat",), "manual-image-review"),
    Role("audio", "creative", None, ("audio", "speech"), "manual-brief"),
    Role("image", "creative", None, ("image", "upscaler"), "manual-brief"),
    Role("video", "creative", None, ("video",), "manual-storyboard"),
    Role("object", "creative", None, ("3d",), "manual-mesh-review"),
)
RETRIEVAL_ROLES = frozenset({"code-architecture", "grounded-language", "embedding", "reranking"})
ADAPTATION_GATES = ("#40", "#243", "#288", "data-rights")


def _hex(value: object, size: int) -> bool:
    return isinstance(value, str) and re.fullmatch(rf"[0-9a-f]{{{size}}}", value) is not None


def _observation(value: Any) -> dict[str, Any]:
    fields = {
        "schema",
        "sourceSha",
        "productSha",
        "registryDigest",
        "registryKind",
        "authorityReviewed",
        "candidates",
        "roles",
        "host",
        "runtimes",
        "runtimeManifests",
        "digest",
    }
    code = "PORTFOLIO_OBSERVATION_REFUSED"
    need(isinstance(value, dict) and value.keys() == fields and value["schema"] == OBSERVATION, code, "unexpected observation shape")
    body = {key: member for key, member in value.items() if key != "digest"}
    need(_hex(value["digest"], 64) and digest_of(body) == value["digest"], code, "observation digest disagrees")
    need(_hex(value["sourceSha"], 40) and _hex(value["productSha"], 40) and _hex(value["registryDigest"], 64), code, "missing revision")
    need(value["registryKind"] == "real" and value["authorityReviewed"] is False, code, "the current no-admission contract changed")
    host = value["host"]
    need(
        isinstance(host, dict)
        and host.keys() == {"system", "arch", "fingerprint"}
        and all(isinstance(host[k], str) for k in ("system", "arch"))
        and _hex(host["fingerprint"], 64),
        code,
        "host observation is incomplete",
    )
    runtimes = value["runtimes"]
    need(isinstance(runtimes, list) and len(runtimes) == 5, code, "runtime matrix is incomplete")
    for cell in runtimes:
        need(
            isinstance(cell, dict)
            and cell.keys() == {"id", "state", "reason"}
            and isinstance(cell["id"], str)
            and cell["state"] in ("unsupported", "blocked")
            and isinstance(cell["reason"], str)
            and bool(cell["reason"]),
            code,
            "runtime observation lacks a no-run reason",
        )
    need(
        {cell["id"] for cell in runtimes} == {"llama.cpp@cpu", "llama.cpp@metal", "llama.cpp@cuda:0", "mlx-lm@metal", "vllm@cuda:0"},
        code,
        "runtime matrix has unknown or duplicate cells",
    )
    manifests = value["runtimeManifests"]
    need(
        isinstance(manifests, dict) and manifests.keys() == {"llama-cpp", "mlx", "vllm"} and all(_hex(v, 64) for v in manifests.values()),
        code,
        "runtime manifests are unbound",
    )
    candidates = value["candidates"]
    expected_kinds = {kind for role in ROLES for kind in role.candidate_kinds}
    need(isinstance(candidates, list) and 0 < len(candidates) <= 64, code, "candidate list is missing or oversized")
    ids: set[str] = set()
    build_ids: set[str] = set()
    for candidate in candidates:
        need(
            isinstance(candidate, dict)
            and candidate.keys() == {"id", "kind", "admission", "builds"}
            and isinstance(candidate["id"], str)
            and candidate["id"] not in ids
            and candidate["kind"] in expected_kinds
            and candidate["admission"] == "pending"
            and isinstance(candidate["builds"], list)
            and len(candidate["builds"]) <= 32,
            code,
            "candidate metadata is invalid or claims admission",
        )
        ids.add(candidate["id"])
        for build in candidate["builds"]:
            need(
                isinstance(build, dict)
                and build.keys() == {"id", "digest"}
                and isinstance(build["id"], str)
                and build["id"] not in build_ids
                and _hex(build["digest"], 64),
                code,
                "build metadata is invalid",
            )
            build_ids.add(build["id"])
    refs = value["roles"]
    needed_roles = {role.registry_role for role in ROLES if role.registry_role is not None}
    need(isinstance(refs, dict) and needed_roles <= refs.keys(), code, "registry roles are incomplete")
    for members in refs.values():
        need(isinstance(members, list) and all(isinstance(id_, str) and id_ in ids for id_ in members), code, "unknown candidate reference")
    return value  # type: ignore[no-any-return]


def _fixtures(value: Any) -> dict[str, dict[str, Any]]:
    code = "PORTFOLIO_FIXTURE_REFUSED"
    need(
        isinstance(value, dict)
        and value.keys() == {"schema", "cases"}
        and value["schema"] == CASES
        and isinstance(value["cases"], list)
        and len(value["cases"]) == len(ROLES),
        code,
        "expected the complete synthetic role matrix",
    )
    cases: dict[str, dict[str, Any]] = {}
    for case in value["cases"]:
        need(
            isinstance(case, dict)
            and case.keys() == {"role", "query", "choices", "expected"}
            and isinstance(case["role"], str)
            and case["role"] not in cases
            and isinstance(case["query"], str)
            and 0 < len(case["query"]) <= 256
            and isinstance(case["choices"], list)
            and 2 <= len(case["choices"]) <= 8
            and all(isinstance(choice, str) and 0 < len(choice) <= 256 for choice in case["choices"]),
            code,
            "invalid synthetic case",
        )
        expected = case["expected"]
        if case["role"] in RETRIEVAL_ROLES:
            need(type(expected) is int and 0 <= expected < len(case["choices"]), code, "expected a reference choice")
        else:
            need(expected in ("native-check-required", "abstain"), code, "this role can only defer safely")
        cases[case["role"]] = case
    need(cases.keys() == {role.id for role in ROLES}, code, "missing or unknown role")
    need(digest_of(value) == CASES_DIGEST, code, "only the pinned synthetic cases may be replayed")
    return cases


def _comparison(role: Role, case: dict[str, Any]) -> dict[str, Any]:
    if role.id in RETRIEVAL_ROLES:
        choices = case["choices"]
        ranked = rerank(OverlapScorer(), case["query"], choices, project="portfolio-fixture", epoch=1, now_ms=lambda: 0, top=len(choices))
        deterministic: int | str = 0
        retrieved = {"state": "synthetic", "choice": ranked.order[0], "passed": ranked.order[0] == case["expected"]}
    else:
        deterministic = "native-check-required" if role.fallback == "native-check-required" else "abstain"
        retrieved = {"state": "not-applicable", "reason": "retrieval does not perform this task"}
    return {
        "caseDigest": digest_of(case),
        "deterministic": {"state": "synthetic", "choice": deterministic, "passed": deterministic == case["expected"]},
        "retrievalAssisted": retrieved,
        "localModel": {"state": "blocked", "reason": "NO_ADMITTED_SPECIALIST", "samples": 0, "metrics": None},
    }


def build_report(observation: Any, fixtures: Any) -> dict[str, Any]:
    """Only the fixed synthetic arms execute. There is no entry point for positive model evidence."""
    snapshot = _observation(observation)
    cases = _fixtures(fixtures)
    rows = []
    for role in ROLES:
        referenced = snapshot["roles"].get(role.registry_role, []) if role.registry_role else []
        candidates = [
            c for c in snapshot["candidates"] if c["kind"] in role.candidate_kinds and (role.registry_role is None or c["id"] in referenced)
        ]
        rows.append(
            {
                "id": role.id,
                "family": role.family,
                "candidateKinds": list(role.candidate_kinds),
                "candidates": candidates,
                "decision": {"fallback": role.fallback, "eligibleServing": False, "reason": "NO_ADMITTED_SPECIALIST"},
                "allowedData": ["synthetic"],
                "fixtureLanguages": ["en"],
                "tools": ["overlap-reranker"] if role.id in RETRIEVAL_ROLES else [],
                "fixtureChoicesMax": 8,
                "comparison": _comparison(role, cases[role.id]),
            }
        )
    body = {
        "schema": REPORT,
        "sourceSha": snapshot["sourceSha"],
        "productSha": snapshot["productSha"],
        "observationDigest": snapshot["digest"],
        "fixturesDigest": digest_of(fixtures),
        "registryDigest": snapshot["registryDigest"],
        "host": snapshot["host"],
        "runtimes": snapshot["runtimes"],
        "runtimeManifests": snapshot["runtimeManifests"],
        "adaptation": {"state": "blocked", "requires": list(ADAPTATION_GATES)},
        "roles": rows,
    }
    return {**body, "digest": digest_of(body)}
