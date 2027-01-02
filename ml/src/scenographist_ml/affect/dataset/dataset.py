"""Immutable evaluation manifests and authorization-checked release handles."""

from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from threading import RLock
from types import MappingProxyType

from ...canonical import Json, canonical, digest_of, parse_json
from ...data.expert_pairs import Rights
from ...errors import Refusal, need
from ..schema.wire import HEX, choice, integer, token
from .catalogue import PURPOSES, Catalogue, Entry, read_catalogue
from .geometry import Geometry, open_geometry
from .split import PARTITIONS, Partition, Placement, Trace, place
from .study import ConsentLease, StudySource, admit_feedback

MANIFEST = "scenographist-model.affect-dataset-manifest/v1"
TOMBSTONE = "scenographist-model.affect-dataset-tombstone/v1"
MAX_TRACES = 1024
MAX_MANIFEST_BYTES = 4 * 1024 * 1024


@dataclass(frozen=True, slots=True)
class AssetSource:
    entry: Entry
    geometry: Geometry
    receipt: str


def _access(rights: Rights, entry: Entry, purpose: str) -> str | None:
    receipt = rights.reference(entry.id, entry.admission_digest(), purpose)
    return None if receipt is None else token(receipt, HEX)


def _distance(entries: Sequence[AssetSource], selected: Sequence[AssetSource], development: Sequence[AssetSource]) -> Json:
    """Observable catalog shift. Counts are by frozen source, with no emotional labels."""
    result: dict[str, Json] = {}
    features: tuple[tuple[str, Callable[[AssetSource], str]], ...] = (
        ("domain", lambda s: s.entry.domain),
        ("locale", lambda s: s.entry.locale),
        ("modality", lambda s: s.entry.exposure.modality),
        ("venue", lambda s: s.entry.venue),
    )
    for key, feature in features:
        full = Counter(feature(s) for s in entries)
        here = Counter(feature(s) for s in selected)
        result[key] = {
            "counts": dict(sorted(here.items())),
            "absentFromPartition": sorted(full.keys() - here.keys()),
            "outOfDevelopment": sorted(here.keys() - {feature(s) for s in development}),
        }
    return result


class Dataset:
    """A frozen plan. Every release rechecks the exact admission receipts and consent leases."""

    def __init__(
        self,
        catalogue: Catalogue,
        purpose: str,
        rights: Rights,
        epoch: int,
        *,
        sources: tuple[AssetSource, ...],
        excluded: Counter[str],
        traces: tuple[Trace, ...],
        leases: tuple[ConsentLease, ...],
    ) -> None:
        self._catalogue = catalogue
        self._purpose = purpose
        self._rights = rights
        self._epoch = epoch
        self._sources = sources
        self._traces = traces
        self._leases = leases
        self._lock = RLock()
        self._tombstone: str | None = None
        self._excluded = MappingProxyType(dict(sorted(excluded.items())))
        self._placements = MappingProxyType(
            place(
                catalogue.split,
                tuple(source.entry for source in sources),
                {source.entry.id: source.geometry for source in sources},
                traces,
                metadata=catalogue.entries,
            )
        )
        self._public = self._encode(custody=False)
        self._private = self._encode(custody=True)
        self.check_current()

    @property
    def catalogue(self) -> Catalogue:
        return self._catalogue

    @property
    def purpose(self) -> str:
        return self._purpose

    @property
    def sources(self) -> tuple[AssetSource, ...]:
        return self._sources

    @property
    def traces(self) -> tuple[Trace, ...]:
        return self._traces

    @property
    def placements(self) -> Mapping[str, Placement]:
        return self._placements

    def check_current(self) -> None:
        with self._lock:
            need(self._tombstone is None, "DATASET_REVOKED", "the frozen export has a tombstone")
            need(self._rights.epoch() == self._epoch, "DATASET_REVOKED", "source rights changed since admission")
            for source in self.sources:
                need(
                    _access(self._rights, source.entry, self.purpose) == source.receipt,
                    "DATASET_REVOKED",
                    "an exact-source receipt is no longer live",
                )
            for lease in self._leases:
                lease.check()
            need(self._rights.epoch() == self._epoch and self._tombstone is None, "DATASET_REVOKED", "authorization changed during release")

    def _encode(self, *, custody: bool) -> str:
        rows: list[Json] = []
        for source in self.sources:
            e = source.entry
            place = self.placements[e.id]
            rows.append(
                {
                    **e.wire(),
                    "kind": "authored-synthetic-reference",
                    "partition": place.partition,
                    "component": place.component,
                    "admissionSha256": e.admission_digest(),
                    "rightsReceiptSha256": source.receipt,
                    "consent": {"state": "not-applicable", "ledgerSha256": None, "purposes": []},
                    "reference": source.geometry.metrics,
                }
            )
        if custody:
            for trace in self.traces:
                place = self.placements[trace.id]
                rows.append(
                    {
                        "id": trace.id,
                        "kind": "authorized-synthetic-study-metadata",
                        "source": trace.source,
                        "partition": place.partition,
                        "component": place.component,
                        "participantGroup": digest_of([self.catalogue.sha256, trace.subject]),
                        "locale": trace.locale,
                        "occasion": trace.occasion,
                        "withdrawn": False,
                        "consent": {"state": "active", "ledgerSha256": trace.ledger, "purposes": ["evaluation"]},
                    }
                )
        development = tuple(s for s in self.sources if self.placements[s.entry.id].partition == "development")
        distribution: dict[str, Json] = {
            label: _distance(self.sources, [source for source in self.sources if self.placements[source.entry.id].partition == label], development)
            for label in PARTITIONS
        }
        body: dict[str, Json] = {
            "schema": MANIFEST,
            "catalogueId": self.catalogue.id,
            "catalogueSha256": self.catalogue.sha256,
            "project": self.catalogue.project,
            "productCommit": self.catalogue.product_commit,
            "rightsEpoch": self._epoch,
            "purpose": self.purpose,
            "synthetic": True,
            "humanLabels": 0,
            "custody": custody,
            "splitPolicy": self.catalogue.split.wire(),
            "partitionProfile": distribution,
            "excluded": self._excluded,
            "entries": rows,
        }
        return canonical({**body, "sha256": digest_of(body)})

    def manifest(self, *, custody: bool = False) -> str:
        """Return approved synthetic fixture metadata, or the separately scoped custody manifest."""
        with self._lock:
            self.check_current()
            # A public catalogue must not disclose participant-linked partitions even indirectly.
            need(custody or not self.traces, "DATASET_CUSTODY", "the linked study catalogue is custodial only")
            return self._private if custody else self._public

    def validate(self, raw: bytes, *, expected_sha256: str, custody: bool = False) -> None:
        document = parse_json(raw, MAX_MANIFEST_BYTES)
        need(
            isinstance(document, dict) and document.get("sha256") == token(expected_sha256, HEX),
            "DATASET_POISON",
            "manifest is not the selected version",
        )
        need(canonical(document) == self.manifest(custody=custody), "DATASET_POISON", "manifest differs from the frozen source and placement")

    def model_inputs(self, partition: Partition) -> tuple[dict[str, Json], ...]:
        """Only whitelisted scene and authored-reference features. No consent or subject keys leave here."""
        need(partition in PARTITIONS, "DATASET_SPLIT", "unknown evaluation partition")
        need(partition != "holdout", "DATASET_HOLDOUT", "the reserved partition requires a separate custody workflow")
        self.check_current()
        rows: tuple[dict[str, Json], ...] = tuple(
            {
                "exposureSha256": s.entry.exposure.digest(),
                "modality": s.entry.exposure.modality,
                "intention": s.entry.intention,
                "reference": dict(s.geometry.metrics),
            }
            for s in self.sources
            if self.placements[s.entry.id].partition == partition
        )
        self.check_current()
        return rows

    def revoke(self, source: str) -> dict[str, Json]:
        """Invalidates both views and emits a deletion receipt for the external export owner."""
        token(source)
        with self._lock:
            if self._tombstone is not None:
                saved: dict[str, Json] = parse_json(self._tombstone)
                need(saved["source"] == source, "DATASET_REVOKED", "the previous export is already invalidated")
                return saved
            need(source in self.placements, "DATASET_REVOKED", "this source was never in the frozen export")
            body: dict[str, Json] = {
                "schema": TOMBSTONE,
                "source": source,
                "project": self.catalogue.project,
                "state": "withdrawn",
                "invalidatedManifestSha256": [parse_json(self._private)["sha256"], parse_json(self._public)["sha256"]],
            }
            result = {**body, "sha256": digest_of(body)}
            self._tombstone = canonical(result)
            return result


def open_dataset(
    raw: bytes,
    *,
    expected_sha256: str,
    project: str,
    purpose: str,
    rights: Rights,
    load: Callable[[str], bytes],
    studies: Sequence[StudySource] = (),
) -> Dataset:
    """Admit only authorized synthetic sources. One malformed authorized source aborts the export."""
    purpose = choice(purpose, PURPOSES)
    catalogue = read_catalogue(raw, expected_sha256=expected_sha256, project=project)
    epoch = integer(rights.epoch())
    sources = []
    excluded: Counter[str] = Counter()
    for entry in catalogue.entries:
        if entry.withdrawn:
            excluded["withdrawn"] += 1
            continue
        if purpose not in entry.purposes or (receipt := _access(rights, entry, purpose)) is None:
            excluded["purpose-or-rights"] += 1
            continue
        need(rights.epoch() == epoch, "DATASET_REVOKED", "rights changed before source open")
        try:
            payload = load(entry.source)
        except OSError:
            raise Refusal("DATASET_SOURCE", "an approved frozen source is unavailable") from None
        geometry = open_geometry(payload, entry, product_commit=catalogue.product_commit)
        need(rights.epoch() == epoch, "DATASET_REVOKED", "rights changed while opening a source")
        sources.append(AssetSource(entry, geometry, receipt))
    need(len(studies) <= 16, "DATASET_LIMIT", "too many synthetic consent ledgers")
    need(sources, "DATASET_EMPTY", "no eligible synthetic sources remain")
    approved = {source.entry.exposure.digest(): source.entry for source in sources}
    traces: list[Trace] = []
    leases: list[ConsentLease] = []
    for study in studies:
        found, lease = admit_feedback(study, approved, project=project, purpose=purpose)
        need(len(traces) + len(found) <= MAX_TRACES, "DATASET_LIMIT", "too many synthetic study metadata records")
        traces.extend(found)
        leases.append(lease)
    return Dataset(
        catalogue,
        purpose,
        rights,
        epoch,
        sources=tuple(sources),
        excluded=excluded,
        traces=tuple(sorted(traces, key=lambda t: t.id)),
        leases=tuple(leases),
    )
