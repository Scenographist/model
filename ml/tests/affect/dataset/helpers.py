"""Public synthetic assets and independently computed catalogue approvals."""

import hashlib
import json
from collections.abc import Mapping
from dataclasses import dataclass, field
from functools import cache
from pathlib import Path
from typing import Any

from scenographist_ml.affect.dataset import Dataset, StudySource, open_dataset, read_catalogue
from scenographist_ml.affect.dataset.catalogue import Catalogue

ROOT = Path(__file__).resolve().parents[4] / "contracts/experience/affect"
GOLD = ROOT / "dataset/gold"


def wire(value: object) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def sha(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


@cache
def atlas() -> dict[str, Any]:
    catalogue = json.loads((GOLD / "catalogue.v1.json").read_bytes())
    sources: dict[str, Any] = {}
    for domain in {entry["domain"] for entry in catalogue["entries"]}:
        shard = json.loads((GOLD / f"{domain}.v1.json").read_bytes())
        sources.update(shard)
    return {"catalogue": catalogue, "sources": sources}


def catalogue_wire(families: set[str] | None = None) -> dict[str, Any]:
    body = atlas()["catalogue"]
    return {
        **body,
        "split": dict(body["split"]),
        "entries": [dict(row) for row in body["entries"] if families is None or row["family"] in families],
    }


def read(value: Mapping[str, Any]) -> Catalogue:
    raw = wire(value)
    return read_catalogue(raw, expected_sha256=sha(raw), project=value["project"])


@dataclass
class FixtureRights:
    allowed: dict[tuple[str, str], str]
    revision: int = 1
    checked: list[tuple[str, str, str]] = field(default_factory=list)

    def epoch(self) -> int:
        return self.revision

    def reference(self, source: str, sha256: str, purpose: str) -> str | None:
        self.checked.append((source, sha256, purpose))
        return self.allowed.get((source, sha256)) if purpose == "evaluation" else None


def permits(catalogue: Mapping[str, Any]) -> FixtureRights:
    return FixtureRights({(e.id, e.admission_digest()): sha(wire(["fixture-approval", e.id])) for e in read(catalogue).entries})


def opened(
    catalogue: Mapping[str, Any] | None = None,
    *,
    rights: FixtureRights | None = None,
    payloads: Mapping[str, Any] | None = None,
    studies: tuple[StudySource, ...] = (),
) -> Dataset:
    selected = catalogue if catalogue is not None else catalogue_wire()
    sources = payloads if payloads is not None else atlas()["sources"]
    raw = wire(selected)
    return open_dataset(
        raw,
        expected_sha256=sha(raw),
        project=selected["project"],
        purpose="evaluation",
        rights=rights if rights is not None else permits(selected),
        load=lambda digest: wire(sources[digest]),
        studies=studies,
    )
