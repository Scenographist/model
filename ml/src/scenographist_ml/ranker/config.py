"""A training recipe. Every number has a bound, and an unknown field is an error."""

from collections.abc import Mapping
from dataclasses import asdict, dataclass
from typing import Any

from ..canonical import Json, digest_of
from ..data.features import FEATURE_VERSION
from ..data.scene import VOCABULARY
from ..errors import Refusal, need
from .loss import LOSSES
from .model import ARCHITECTURES

CONFIG_SCHEMA = "scenographist-model.ranker-recipe/v1"
_BOUNDS: Mapping[str, tuple[float, float]] = {
    "learningRate": (1e-6, 1.0), "l2": (0.0, 1.0), "clip": (1e-3, 100.0), "epochs": (1, 1000), "batch": (1, 256), "warmupSteps": (0, 10_000),
    "patience": (1, 1000), "minImprovement": (0.0, 1.0), "maxSteps": (1, 100_000), "maxSeconds": (1, 3600), "seed": (0, 2**31),
}  # fmt: skip
_WHOLE = ("epochs", "batch", "warmupSteps", "patience", "maxSteps", "maxSeconds", "seed")


@dataclass(frozen=True, slots=True)
class Recipe:
    architecture: str
    loss: str
    learningRate: float
    l2: float
    clip: float
    epochs: int
    batch: int
    warmupSteps: int
    patience: int
    minImprovement: float
    maxSteps: int
    maxSeconds: int
    seed: int

    def to_json(self) -> dict[str, Json]:
        return {"schema": CONFIG_SCHEMA, "status": "specified-not-run", "features": FEATURE_VERSION, "vocabulary": VOCABULARY, **asdict(self)}

    def digest(self) -> str:
        return digest_of(self.to_json())


def read_recipe(value: Any) -> Recipe:
    head = {"schema": CONFIG_SCHEMA, "status": "specified-not-run", "features": FEATURE_VERSION, "vocabulary": VOCABULARY}
    if not isinstance(value, Mapping) or set(value) != {*head, "architecture", "loss", *_BOUNDS}:
        raise Refusal("CONFIG_REFUSED", "missing or unknown fields")
    need(all(value[k] == v for k, v in head.items()), "CONFIG_REFUSED", "made for another version")
    need(value["architecture"] in ARCHITECTURES and value["loss"] in LOSSES, "CONFIG_REFUSED", "architecture or loss")
    for name, (low, high) in _BOUNDS.items():
        n = value[name]
        ok = isinstance(n, int if name in _WHOLE else int | float) and not isinstance(n, bool) and low <= n <= high
        need(ok, "CONFIG_REFUSED", f"{name} is not from {low} to {high}")
    return Recipe(**{k: v for k, v in value.items() if k not in head})
