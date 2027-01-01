"""One evaluation partition per connected component of authorized lineage."""

from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from itertools import combinations
from typing import Literal

from ...canonical import digest_of
from ...data.expert_pairs import Source, together
from ...data.splits import split_of
from ...errors import need
from .catalogue import Entry, SplitPolicy
from .geometry import Geometry, layout_key, near_duplicate

type Partition = Literal["development", "validation", "holdout"]
PARTITIONS: tuple[Partition, ...] = ("development", "validation", "holdout")


@dataclass(frozen=True, slots=True)
class Trace:
    """Authorized synthetic study metadata. This object holds no response values or text."""

    id: str
    source: str
    subject: str = field(repr=False)
    locale: str
    ledger: str
    occasion: str


@dataclass(frozen=True, slots=True)
class Placement:
    component: str
    partition: Partition


def _links(prepared: Mapping[str, Geometry]) -> dict[str, set[str]]:
    edges: dict[str, set[str]] = defaultdict(set)
    shapes: dict[tuple[object, ...], list[tuple[str, Geometry]]] = defaultdict(list)
    exact: dict[tuple[object, ...], str] = {}
    for id, shape in sorted(prepared.items()):
        root = exact.setdefault((shape.bounds, shape.boxes), id)
        if root == id:
            shapes[layout_key(shape)].append((id, shape))
        else:
            edge = "near:" + digest_of([root, id])
            edges[root].add(edge)
            edges[id].add(edge)
    for group in shapes.values():
        for (one, a), (other, b) in combinations(group, 2):
            if near_duplicate(a, b):
                edge = "near:" + digest_of([one, other])
                edges[one].add(edge)
                edges[other].add(edge)
    return edges


def connected(
    entries: Sequence[Entry],
    geometries: Mapping[str, Geometry],
    traces: Sequence[Trace] = (),
) -> dict[str, str]:
    """Reuse the dataset compiler's family/world/asset/contributor transitive closure."""
    by_id = {entry.id: entry for entry in entries}
    need(
        len(by_id) == len(entries)
        and len({*by_id, *(trace.id for trace in traces)}) == len(entries) + len(traces)
        and geometries.keys() <= by_id.keys()
        and all(trace.source in by_id for trace in traces),
        "DATASET_POISON",
        "the linkage index is incomplete, ambiguous or duplicated",
    )
    near = _links(geometries)

    def descriptor(id: str, entry: Entry, subject: str | None) -> Source:
        asset_links = {f"asset:{value}" for a in entry.assets for value in (a.sha256, a.origin)}
        asset_links.update(f"asset-id:{a.id}" for a in entry.assets)
        # This is the documented linkage-only input to together. This path does not compile ranker edits.
        return Source(
            id=id,
            sha256=entry.source,
            size=1,
            purposes=frozenset(entry.purposes),
            consent_sha256=entry.admission_digest(),
            holder=entry.exposure.project_id,
            domain=entry.domain,
            family=entry.family,
            world=f"{entry.exposure.project_id}:{entry.exposure.scene_id}",
            assets=tuple(sorted(asset_links | near[entry.id])),
            before=entry.exposure.take_sha256,
            after=entry.exposure.take_sha256,
            sealed=False,
            contributor=subject,
        )

    lineage = [descriptor(entry.id, entry, None) for entry in entries]
    lineage.extend(descriptor(trace.id, by_id[trace.source], trace.subject) for trace in traces)
    return together(lineage)


def place(
    policy: SplitPolicy,
    entries: Sequence[Entry],
    geometries: Mapping[str, Geometry],
    traces: Sequence[Trace],
    *,
    metadata: Sequence[Entry] | None = None,
) -> dict[str, Placement]:
    all_entries = metadata if metadata is not None else entries
    joined = connected(all_entries, geometries, traces)
    groups: dict[str, list[str]] = defaultdict(list)
    for id, component in sorted(joined.items()):
        groups[component].append(id)
    by_id = {entry.id: entry for entry in all_entries}
    reserved = {joined[e.id] for e in all_entries if policy.reserved(e, e.locale)}
    reserved.update(joined[trace.id] for trace in traces if policy.reserved(by_id[trace.source], trace.locale))
    result = {}
    allowed = {*geometries, *(trace.id for trace in traces)}
    for root, ids in groups.items():
        name = digest_of([id for id in ids if id in by_id])
        choice = "holdout" if root in reserved else PARTITIONS[("train", "validation", "test").index(split_of(name, policy.seed))]
        result.update({id: Placement(name, choice) for id in ids if id in allowed})
    return result
