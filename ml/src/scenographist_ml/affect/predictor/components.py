"""Connected scene and participant components used for splitting and inference statistics."""

from collections import defaultdict
from collections.abc import Sequence

from ...errors import need
from .contract import Cohort, Packet


def identities(row: Cohort) -> tuple[str, ...]:
    exposure = row.condition.exposure
    return (
        "scene:" + exposure.scene_id,
        "take:" + exposure.take_sha256,
        "graph:" + exposure.graph_sha256,
        "family:" + row.family,
        "component:" + row.component,
        *("lineage:" + key for key in row.lineage),
        *("person:" + key for key in row.participants),
    )


def disjoint(packets: Sequence[Packet]) -> None:
    used: dict[str, str] = {}
    for packet in packets:
        for row in packet.cohorts:
            for key in identities(row):
                need(used.setdefault(key, packet.split) == packet.split, "PREDICTOR_LEAKAGE", "participant, take or scene lineage spans partitions")


def clusters(rows: Sequence[Cohort]) -> tuple[tuple[int, ...], ...]:
    labels = list(range(len(rows)))
    seen: dict[str, int] = {}

    def root(index: int) -> int:
        while labels[index] != index:
            labels[index] = labels[labels[index]]
            index = labels[index]
        return index

    for index, row in enumerate(rows):
        for key in identities(row):
            a, b = root(index), root(seen.setdefault(key, index))
            labels[max(a, b)] = min(a, b)
    grouped: dict[int, list[int]] = defaultdict(list)
    for index in range(len(rows)):
        grouped[root(index)].append(index)
    return tuple(tuple(indices) for indices in grouped.values())
