"""Non-destructive linear-light grades and a bounded sRGB display proof."""

import re
from dataclasses import dataclass
from math import isfinite

import numpy as np
from numpy.typing import NDArray

from ...canonical import digest_of
from ...errors import Refusal, need

MAX_PIXELS = 4096 * 2304
_SRGB_DECODE_CUT = 0.04045
_SRGB_ENCODE_CUT = 0.0031308
_SRGB_GAMMA = 2.4
CONFIG_SHA256 = digest_of(
    {
        "schema": "sceno.model.colour-reference/v1",
        "working": ["rec709", "D65", "linear", "full"],
        "output": ["rec709", "D65", "srgb", "full", "straight", "8-bit"],
        "decodeCut": _SRGB_DECODE_CUT,
        "encodeCut": _SRGB_ENCODE_CUT,
        "gamma": _SRGB_GAMMA,
        "displayRange": [0, 1],
    }
)
HEX = re.compile(r"[a-f0-9]{64}")


@dataclass(frozen=True)
class Metadata:
    primaries: str
    white: str
    transfer: str
    range: str
    alpha: str
    role: str


@dataclass(frozen=True)
class Locks:
    scene: str
    materials: str
    depth: str
    object_mask: str


@dataclass(frozen=True)
class Source:
    rgb: NDArray[np.float32] | NDArray[np.uint8]
    alpha: NDArray[np.float32]
    metadata: Metadata | None
    locks: Locks
    camera: str


@dataclass(frozen=True)
class Grade:
    exposure_stops: float
    balance: tuple[float, float, float]


@dataclass(frozen=True)
class Proof:
    linear: NDArray[np.float64]
    rgb8: NDArray[np.uint8]
    alpha: NDArray[np.float32]
    delivery: Metadata
    locks: Locks
    camera: str
    recipe_sha256: str
    above_white_channels: int


def _number(value: float, lower: float, upper: float) -> bool:
    return type(value) in (float, int) and lower <= value <= upper and isfinite(value)


def proof(source: Source, grade: Grade, configuration: str, *, lut: str | None = None) -> Proof:
    """Apply a grade to a new scene-linear image and encode a separate display proof."""
    need(configuration == CONFIG_SHA256 and lut is None, "CONFIG_REFUSED", "only the built-in reference configuration is qualified here")
    meta = source.metadata
    if not isinstance(meta, Metadata):
        raise Refusal("COLOUR_UNSUPPORTED", "complete source colour and alpha tags are required")
    need(
        (meta.primaries, meta.white, meta.range, meta.role) == ("rec709", "D65", "full", "beauty")
        and meta.alpha in ("straight", "premultiplied")
        and meta.transfer in ("linear", "srgb"),
        "COLOUR_UNSUPPORTED",
        "this proof supports only full-range Rec.709/sRGB beauty data at D65",
    )
    need(
        all(
            isinstance(sha, str) and HEX.fullmatch(sha) is not None
            for sha in (source.locks.scene, source.locks.materials, source.locks.depth, source.locks.object_mask, source.camera)
        ),
        "PROVENANCE_REFUSED",
        "the proof must reference a frozen scene, material set, depth, mask and camera",
    )
    need(
        _number(grade.exposure_stops, -16, 16) and len(grade.balance) == 3 and all(_number(v, 0, 16) and v != 0 for v in grade.balance),
        "GRADE_REFUSED",
        "exposure and the three positive channel gains must be finite and bounded",
    )

    rgb, alpha = source.rgb, source.alpha
    need(
        isinstance(rgb, np.ndarray)
        and rgb.ndim == 3
        and rgb.shape[2] == 3
        and 0 < rgb.shape[0] * rgb.shape[1] <= MAX_PIXELS
        and isinstance(alpha, np.ndarray)
        and alpha.dtype == np.float32
        and alpha.shape == rgb.shape[:2],
        "RASTER_REFUSED",
        "expected bounded RGB pixels and a matching float32 alpha plane",
    )
    dtype = np.float32 if meta.transfer == "linear" else np.uint8
    need(
        rgb.dtype == dtype and (meta.transfer == "linear" or meta.alpha == "straight"),
        "TRANSFER_MISMATCH",
        "linear requires float32 and sRGB requires straight-alpha uint8",
    )
    need(
        np.isfinite(rgb).all() and (rgb >= 0).all() and np.isfinite(alpha).all() and (alpha >= 0).all() and (alpha <= 1).all(),
        "SAMPLE_REFUSED",
        "linear RGB must be finite and nonnegative; alpha must be between zero and one",
    )

    linear = rgb.astype(np.float64)
    if meta.transfer == "srgb":
        linear /= 255.0
        linear = np.where(linear <= _SRGB_DECODE_CUT, linear / 12.92, ((linear + 0.055) / 1.055) ** _SRGB_GAMMA)
    if meta.alpha == "premultiplied":
        visible = alpha > 0
        need(not np.any(rgb[~visible]), "SAMPLE_REFUSED", "zero alpha must have zero premultiplied colour")
        np.divide(linear, alpha[..., None], out=linear, where=visible[..., None])
    linear *= np.asarray(grade.balance) * (2**grade.exposure_stops)
    clipped = int(np.count_nonzero((linear > 1) & (alpha[..., None] > 0)))
    display = np.clip(linear, 0, 1)
    encoded = np.where(display <= _SRGB_ENCODE_CUT, display * 12.92, 1.055 * display ** (1 / _SRGB_GAMMA) - 0.055)
    recipe = digest_of({"config": configuration, "stops": grade.exposure_stops, "balance": list(grade.balance)})
    return Proof(
        linear,
        np.rint(encoded * 255).astype(np.uint8),
        alpha.copy(),
        Metadata("rec709", "D65", "srgb", "full", "straight", "beauty"),
        source.locks,
        source.camera,
        recipe,
        clipped,
    )
