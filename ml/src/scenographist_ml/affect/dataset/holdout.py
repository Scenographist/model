"""Public reservations and salted custody manifests for the Session 09 handoff."""

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field, replace

from ...canonical import Json, digest_of, parse_json
from ...errors import need
from ..schema.wire import HEX, token
from .catalogue import Entry
from .dataset import Dataset
from .geometry import Geometry
from .split import Trace, connected

RESERVATION = "scenographist-model.affect-dataset-reservation/v1"
OFFER = "scenographist-model.affect-dataset-holdout-offer/v1"


def reservation(dataset: Dataset) -> dict[str, Json]:
    """Inventory of the public, synthetic holdout partition for regression."""
    dataset.check_current()
    public = parse_json(dataset.manifest())
    entries = [
        {"id": source.entry.id, "domain": source.entry.domain, "family": source.entry.family,
         "exposureSha256": source.entry.exposure.digest(), "sourceSha256": source.entry.source}
        for source in dataset.sources if dataset.placements[source.entry.id].partition == "holdout"
    ]  # fmt: skip
    need(entries, "DATASET_HOLDOUT", "the public catalogue has no reserved referral cases")
    body: dict[str, Json] = {
        "schema": RESERVATION,
        "datasetSha256": public["sha256"],
        "synthetic": True,
        "state": "public-regression",
        "independentlyQualified": False,
        "cases": entries,
    }
    dataset.check_current()
    return {**body, "sha256": digest_of(body)}


@dataclass(frozen=True, slots=True)
class Custody:
    author: str
    custodian: str
    scorer: str
    reviewer: str
    attestation_sha256: str
    salt: str = field(repr=False)


type ReviewAuthority = Callable[[Custody, str, tuple[str, ...]], bool]


def independent_offer(
    candidate: Dataset,
    *,
    exposed: Sequence[Dataset],
    custody: Custody,
    builders: frozenset[str],
    authorize: ReviewAuthority,
) -> dict[str, Json]:
    """Build only a blind offer for independent human review.

    The caller supplies the authorized complete public/development history, including
    past private runs seen by builders. Author and custodian identities are attested
    by a separate reviewer outside the dataset application.
    """
    identities = {token(value) for value in (custody.author, custody.custodian, custody.scorer, custody.reviewer)}
    token(custody.attestation_sha256, HEX)
    token(custody.salt, HEX)
    need(
        len(exposed) <= 16
        and sum(len(dataset.catalogue.entries) for dataset in (candidate, *exposed)) <= 512
        and sum(len(dataset.traces) for dataset in (candidate, *exposed)) <= 2048,
        "DATASET_LIMIT",
        "the holdout exposure history exceeds the bounded review size",
    )
    need(
        exposed and builders and len(identities) == 4 and identities.isdisjoint(builders),
        "DATASET_HOLDOUT",
        "independent custody has not been declared",
    )
    need(
        all(candidate.placements[source.entry.id].partition == "holdout" for source in candidate.sources),
        "DATASET_HOLDOUT",
        "the independent offer may contain only pre-reserved components",
    )
    private = parse_json(candidate.manifest(custody=True))
    previous = tuple(sorted({parse_json(d.manifest(custody=True))["sha256"] for d in exposed}))
    need(
        authorize(custody, private["sha256"], previous) is True,
        "DATASET_HOLDOUT",
        "the custody authority did not approve the candidate and exposure boundary",
    )
    entries: list[Entry] = []
    geometries: dict[str, Geometry] = {}
    traces: list[Trace] = []
    for index, current in enumerate((candidate, *exposed)):
        current.check_current()
        prefix = f"{index}:"
        entries.extend(replace(entry, id=prefix + entry.id) for entry in current.catalogue.entries)
        geometries.update({prefix + source.entry.id: source.geometry for source in current.sources})
        traces.extend(replace(t, id=prefix + t.id, source=prefix + t.source) for t in current.traces)
    groups = connected(entries, geometries, traces)
    new = {root for key, root in groups.items() if key.startswith("0:")}
    old = {root for key, root in groups.items() if not key.startswith("0:")}
    need(new.isdisjoint(old), "DATASET_HOLDOUT_LEAK", "an independent candidate shares lineage with exposed evaluation material")
    commitments = sorted({digest_of([OFFER, custody.salt, placement.component, private["sha256"]]) for placement in candidate.placements.values()})
    body: dict[str, Json] = {
        "schema": OFFER,
        "state": "ready-for-independent-review",
        "synthetic": True,
        "independentlyQualified": False,
        "attestationSha256": custody.attestation_sha256,
        "commitments": commitments,
        "families": len({s.entry.family for s in candidate.sources}),
    }
    for dataset in (candidate, *exposed):
        dataset.check_current()
    need(authorize(custody, private["sha256"], previous) is True, "DATASET_HOLDOUT", "custody authority changed during preparation")
    return {**body, "sha256": digest_of(body)}
