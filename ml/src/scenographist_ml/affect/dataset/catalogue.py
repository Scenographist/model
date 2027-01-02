"""Owner-approved synthetic intake metadata. No source is opened while reading this."""

import re
from dataclasses import dataclass
from typing import Final

from ...canonical import Json, canonical, digest_of, parse_json, sha256_hex
from ...errors import need
from ..schema import ExposureContext, read_exposure
from ..schema.exposure import MODALITIES
from ..schema.wire import HEX, LOCALE, choice, fields, items, token

CATALOGUE: Final = "scenographist-model.affect-dataset-catalogue/v1"
PAYLOAD: Final = "scenographist-model.affect-dataset-source/v1"
DOMAINS: Final = ("museum-exhibition", "architecture", "hospitality", "stage", "immersive-installation", "virtual-world")
INTENTIONS: Final = ("orientation", "welcome", "anticipation", "reflection", "dwell", "release")
PURPOSES: Final = ("evaluation", "research")
LICENCES: Final = ("original-fixture", "CC0-1.0", "CC-BY-4.0", "documented-permission")
PRODUCT_COMMIT = re.compile(r"[0-9a-f]{40}")
MAX_ITEMS: Final = 256
MAX_SOURCE_BYTES: Final = 192 * 1024
MAX_CATALOGUE_BYTES: Final = 768 * 1024


@dataclass(frozen=True, slots=True)
class Asset:
    id: str
    sha256: str
    origin: str

    def wire(self) -> dict[str, Json]:
        return {"id": self.id, "sha256": self.sha256, "originSha256": self.origin}


@dataclass(frozen=True, slots=True)
class Entry:
    id: str
    domain: str
    family: str
    venue: str
    locale: str
    intention: str
    exposure: ExposureContext
    assets: tuple[Asset, ...]
    source: str
    licence: str
    purposes: tuple[str, ...]
    withdrawn: bool

    def wire(self) -> dict[str, Json]:
        return {
            "id": self.id, "domain": self.domain, "family": self.family, "venue": self.venue, "locale": self.locale,
            "intention": self.intention, "exposure": self.exposure.to_json(), "assets": [asset.wire() for asset in self.assets],
            "sourceSha256": self.source, "licence": self.licence, "purposes": self.purposes, "withdrawn": self.withdrawn,
        }  # fmt: skip

    def admission_digest(self) -> str:
        # Authorizing bytes alone would allow family, scope, attributed assets or purpose to be replaced.
        return digest_of(self.wire())


@dataclass(frozen=True, slots=True)
class SplitPolicy:
    seed: str
    venues: tuple[str, ...]
    locales: tuple[str, ...]
    modalities: tuple[str, ...]

    def reserved(self, entry: Entry, locale: str) -> bool:
        return entry.venue in self.venues or locale in self.locales or entry.exposure.modality in self.modalities

    def wire(self) -> dict[str, Json]:
        return {"seed": self.seed, "holdoutVenues": self.venues, "holdoutLocales": self.locales, "holdoutModalities": self.modalities}


@dataclass(frozen=True, slots=True)
class Catalogue:
    id: str
    project: str
    product_commit: str
    split: SplitPolicy
    entries: tuple[Entry, ...]
    sha256: str


def _unique(values: list[str]) -> tuple[str, ...]:
    need(len(set(values)) == len(values), "DATASET_SHAPE", "list entries must be distinct")
    return tuple(sorted(values))


def _entry(raw: object, project: str) -> Entry:
    row = fields(raw, "id domain family venue locale intention exposure assets sourceSha256 licence purposes withdrawn")
    exposure = read_exposure(canonical(row["exposure"]))
    need(exposure.project_id == project, "DATASET_SCOPE", "exposure is for another project")
    assets = []
    for item in items(row["assets"], 0, 32):
        asset = fields(item, "id sha256 originSha256")
        assets.append(Asset(token(asset["id"]), token(asset["sha256"], HEX), token(asset["originSha256"], HEX)))
    need(len({asset.id for asset in assets}) == len(assets), "DATASET_POISON", "asset lineage is repeated")
    need(type(row["withdrawn"]) is bool, "DATASET_SHAPE", "withdrawal status must be explicit")
    return Entry(
        token(row["id"]), choice(row["domain"], DOMAINS), token(row["family"]), token(row["venue"]), token(row["locale"], LOCALE),
        choice(row["intention"], INTENTIONS), exposure, tuple(sorted(assets, key=lambda a: a.id)), token(row["sourceSha256"], HEX),
        choice(row["licence"], LICENCES), _unique([choice(use, PURPOSES) for use in items(row["purposes"], 0, 2)]), row["withdrawn"],
    )  # fmt: skip


def read_catalogue(raw: bytes, *, expected_sha256: str, project: str) -> Catalogue:
    """The custodian supplies the approved digest and project independently of the bytes."""
    need(len(raw) <= MAX_CATALOGUE_BYTES, "DATASET_LIMIT", "catalogue exceeds the bounded input size")
    need(sha256_hex(raw) == token(expected_sha256, HEX), "DATASET_POISON", "catalogue digest differs from its approval")
    v = fields(parse_json(raw, MAX_CATALOGUE_BYTES), "schema synthetic id project productCommit split entries")
    need(v["schema"] == CATALOGUE and v["synthetic"] is True, "DATASET_SYNTHETIC", "only declared synthetic fixture catalogues are served")
    need(v["project"] == token(project), "DATASET_SCOPE", "catalogue is for another project")
    s = fields(v["split"], "seed holdoutVenues holdoutLocales holdoutModalities")
    split = SplitPolicy(
        token(s["seed"]),
        _unique([token(x) for x in items(s["holdoutVenues"], 0, 32)]),
        _unique([token(x, LOCALE) for x in items(s["holdoutLocales"], 0, 16)]),
        _unique([choice(x, MODALITIES) for x in items(s["holdoutModalities"], 0, len(MODALITIES))]),
    )
    entries = tuple(sorted((_entry(x, project) for x in items(v["entries"], 1, MAX_ITEMS)), key=lambda entry: entry.id))
    need(len({entry.id for entry in entries}) == len(entries), "DATASET_POISON", "source identity is repeated")
    need(len({entry.exposure.digest() for entry in entries}) == len(entries), "DATASET_POISON", "frozen exposure is repeated")
    return Catalogue(token(v["id"]), project, token(v["productCommit"], PRODUCT_COMMIT), split, entries, expected_sha256)
