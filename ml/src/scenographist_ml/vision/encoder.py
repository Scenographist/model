"""The place where an approved vision model would connect. There is none, so it always refuses."""

from typing import Protocol

import numpy as np
from numpy.typing import NDArray

from ..errors import Refusal


class VisionEncoder(Protocol):
    """Turns a greyscale picture into one vector, for search. Its output is never a measurement."""

    model_sha256: str
    width: int

    def encode(self, pixels: NDArray[np.uint8]) -> NDArray[np.float32]: ...


def load_encoder(model_sha256: str) -> VisionEncoder:
    raise Refusal("MODEL_BLOCKED", f"no vision model is admitted, so {model_sha256[:12]} is not opened")
