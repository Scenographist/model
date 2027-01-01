"""Non-destructive linear-light grades and bounded D65 display proofs."""

import re
from dataclasses import dataclass
from math import isfinite
from typing import Literal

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
# Linear RGB transforms through XYZ, using the CSS Color 4 sRGB and Display-P3
# primaries and the shared D65 white point. Rows map RGB to one output channel.
_REC709_TO_P3 = (
    (0.8224619687143623, 0.1775380312856377, 0.0),
    (0.0331941988509616, 0.9668058011490382, 0.0),
    (0.0170826307211200, 0.0723974406639634, 0.9105199286149168),
)
_P3_TO_REC709 = (
    (1.2249401762805596, -0.2249401762805597, 0.0),
    (-0.0420569547096880, 1.042056954709688, 0.0),
    (-0.0196375545903344, -0.0786360455506318, 1.098273600140966),
)
_MATRIX_EPS = 1e-12  # Round-off near a neutral range endpoint, in linear output units.
WIDE_CONFIG_SHA256 = digest_of(
    {
        "schema": "sceno.model.colour-reference-wide/v1",
        "base": CONFIG_SHA256,
        "working": ["rec709", "D65", "linear", "full"],
        "wideOutput": ["display-p3", "D65", "srgb", "full", "straight", "8-bit"],
        "rec709ToP3": _REC709_TO_P3,
        "p3ToRec709": _P3_TO_REC709,
        "matrixEpsilon": _MATRIX_EPS,
    }
)
type Display = Literal["srgb", "display-p3"]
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
    below_black_channels: int = 0


def _number(value: float, lower: float, upper: float) -> bool:
    return type(value) in (float, int) and lower <= value <= upper and isfinite(value)


def proof(
    source: Source,
    grade: Grade,
    configuration: str,
    *,
    lut: str | None = None,
    display: Display = "srgb",
    expected_scene: str | None = None,
) -> Proof:
    """Apply a grade to a new scene-linear image and encode a separate display proof."""
    wide = configuration == WIDE_CONFIG_SHA256
    need(
        configuration in (CONFIG_SHA256, WIDE_CONFIG_SHA256) and lut is None
        and (display == "srgb" or (display == "display-p3" and wide)),
        "CONFIG_REFUSED",
        "the selected profile or LUT is outside the built-in reference configuration",
    )  # fmt: skip
    need(expected_scene is None or expected_scene == source.locks.scene, "STALE_COLOUR_SCENE", "the grade targets a different scene revision")
    meta = source.metadata
    if not isinstance(meta, Metadata):
        raise Refusal("COLOUR_UNSUPPORTED", "complete source colour and alpha tags are required")
    need(
        (meta.white, meta.range, meta.role) == ("D65", "full", "beauty")
        and (meta.primaries == "rec709" or (meta.primaries == "display-p3" and wide))
        and meta.alpha in ("straight", "premultiplied")
        and meta.transfer in ("linear", "srgb"),
        "COLOUR_UNSUPPORTED",
        "the selected proof requires qualified full-range D65 beauty data",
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
    if meta.primaries == "display-p3":
        linear = linear @ np.asarray(_P3_TO_REC709).T
    linear *= np.asarray(grade.balance) * (2**grade.exposure_stops)
    delivery_linear = linear @ np.asarray(_REC709_TO_P3).T if display == "display-p3" else linear
    visible_channels = alpha[..., None] > 0
    epsilon = _MATRIX_EPS if display == "display-p3" or meta.primaries == "display-p3" else 0
    clipped = int(np.count_nonzero((delivery_linear > 1 + epsilon) & visible_channels))
    below = int(np.count_nonzero((delivery_linear < -epsilon) & visible_channels))
    bounded = np.clip(delivery_linear, 0, 1)
    encoded = np.where(bounded <= _SRGB_ENCODE_CUT, bounded * 12.92, 1.055 * bounded ** (1 / _SRGB_GAMMA) - 0.055)
    recipe = digest_of({
        "config": configuration, "stops": grade.exposure_stops, "balance": list(grade.balance),
        **({"display": display, "inputPrimaries": meta.primaries} if wide else {}),
    })  # fmt: skip
    return Proof(
        linear,
        np.rint(encoded * 255).astype(np.uint8),
        alpha.copy(),
        Metadata("display-p3" if display == "display-p3" else "rec709", "D65", "srgb", "full", "straight", "beauty"),
        source.locks,
        source.camera,
        recipe,
        clipped,
        below,
    )
