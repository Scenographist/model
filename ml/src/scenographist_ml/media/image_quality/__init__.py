"""Registered, full-region comparison on an exact integer box-resampling grid."""

import re
from dataclasses import dataclass
from typing import Literal

import numpy as np
from numpy.typing import NDArray

MAX_PIXELS = 4096 * 2304
# Fixed for the synthetic linear-light reference. These are not release tolerances.
MIN_CONFIDENCE = 0.75
MAX_COLOUR_ERROR = 0.025
MAX_UNVERIFIED_DETAIL = 0.06
MAX_LOST_NATIVE_DETAIL = 0.06
_DETAIL_TILE = 256
MAX_ALPHA_ERROR = 1 / 255  # One code in the 8-bit delivery mask.
HEX = re.compile(r"[a-f0-9]{64}")


@dataclass(frozen=True)
class Registration:
    scene: str
    revision: int
    camera: str
    geometry: str
    region: tuple[int, int, int, int]  # x, y, width, height on the registered source.
    transform: str
    receipt: str


@dataclass(frozen=True)
class Frame:
    registration: Registration
    rgb: NDArray[np.float32]  # Linear SDR RGB, [0, 1].
    ids: NDArray[np.int32]  # Stable geometry IDs, -1 for background.
    alpha: NDArray[np.float32]
    confidence: NDArray[np.float32]


@dataclass(frozen=True)
class Decision:
    status: Literal["accepted", "blocked", "rejected"]
    reasons: tuple[str, ...]
    detail: Literal["reference-band-only", "candidate-band-only"] | None = None
    compared_pixels: int = 0
    transparent_pixels: int = 0
    low_confidence_pixels: int = 0
    max_colour_error: float | None = None
    mean_colour_error: float | None = None
    peak_unverified_detail: float | None = None
    newly_clipped_channels: int = 0
    max_alpha_error: float | None = None
    transparent_rgb_error: float | None = None
    low_confidence_rgb_error: float | None = None
    peak_lost_reference_detail: float | None = None


def _registered(r: Registration, approved: str) -> bool:
    return (
        isinstance(r, Registration)
        and all(isinstance(s, str) and HEX.fullmatch(s) is not None for s in (r.scene, r.camera, r.geometry, r.receipt))
        and r.receipt == approved
        and r.transform == "aligned-box/v1"
        and type(r.revision) is int
        and r.revision >= 0
        and isinstance(r.region, tuple)
        and len(r.region) == 4
        and all(type(n) is int and 0 <= n < 2**31 for n in r.region)
        and min(r.region[2:]) > 0
        and max(r.region[0] + r.region[2], r.region[1] + r.region[3]) <= 2**31
    )


def _shape(frame: Frame, region: tuple[int, int, int, int]) -> tuple[int, int] | None:
    rgb = frame.rgb
    if not isinstance(rgb, np.ndarray) or rgb.dtype != np.float32 or rgb.ndim != 3 or rgb.shape[2] != 3:
        return None
    h, w, _ = rgb.shape
    if not 0 < w * h <= MAX_PIXELS or w * region[3] != h * region[2]:
        return None
    for plane, dtype in ((frame.ids, np.int32), (frame.alpha, np.float32), (frame.confidence, np.float32)):
        if not isinstance(plane, np.ndarray) or plane.dtype != dtype or plane.shape != (h, w):
            return None
    return h, w


def _valid(frame: Frame) -> bool:
    return bool(
        (frame.ids >= -1).all()
        and all(np.isfinite(a).all() and (a >= 0).all() and (a <= 1).all() for a in (frame.rgb, frame.alpha, frame.confidence))
    )


def _fine_detail(
    fine: NDArray[np.float32],
    reduced: NDArray[np.float64],
    eligible: NDArray[np.bool_],
    scale: int,
    clipping_reference: NDArray[np.float32] | None,
) -> tuple[float, int]:
    """Inspect fine pixels without materializing an image-sized expanded reference."""
    peak = 0.0
    clipped = 0
    height, width = eligible.shape
    for top in range(0, height, _DETAIL_TILE):
        y = slice(top, min(top + _DETAIL_TILE, height))
        rows = np.arange(y.start, y.stop) // scale
        for left in range(0, width, _DETAIL_TILE):
            x = slice(left, min(left + _DETAIL_TILE, width))
            columns = np.arange(x.start, x.stop) // scale
            index = (rows[:, None], columns[None, :])
            pixels = fine[y, x]
            inside = eligible[y, x, None]
            peak = max(peak, float(np.max(np.abs(pixels - reduced[index]), where=inside, initial=0)))
            if clipping_reference is not None:
                clipped += int(np.count_nonzero((clipping_reference[index] < 1 - MAX_COLOUR_ERROR) & (pixels >= 1) & inside))
    return peak, clipped


def compare(reference: Frame, candidate: Frame, *, approved: str) -> Decision:
    """Compare only an approved common region; unknown inputs never get numerical scores."""
    reg = reference.registration
    if not _registered(reg, approved) or candidate.registration != reg:
        return Decision("blocked", ("registration-mismatch",))
    ref_shape, cand_shape = _shape(reference, reg.region), _shape(candidate, reg.region)
    if ref_shape is None or cand_shape is None:
        return Decision("blocked", ("image-shape",))
    if not _valid(reference) or not _valid(candidate):
        return Decision("blocked", ("sample-domain",))

    candidate_finer = cand_shape[1] > ref_shape[1]
    fine, coarse = (candidate, reference) if candidate_finer else (reference, candidate)
    h, w = coarse.ids.shape
    fine_h, fine_w = fine.ids.shape
    scale, rem = divmod(fine_w, w)
    if rem or scale * h != fine_h:
        return Decision("blocked", ("unsupported-resampling-grid",))
    shape = (h, scale, w, scale)
    coarse_alpha = (coarse.alpha == 1)[:, None, :, None]
    fine_alpha = (fine.alpha == 1).reshape(shape)
    coarse_conf = (coarse.confidence >= MIN_CONFIDENCE)[:, None, :, None]
    fine_conf = (fine.confidence >= MIN_CONFIDENCE).reshape(shape)
    if not np.all(coarse_alpha == fine_alpha) or not np.all((coarse_conf == fine_conf) | ~fine_alpha):
        return Decision("rejected", ("coverage-changed",))
    fine_eligible = fine_alpha & fine_conf
    if np.any((fine.ids.reshape(shape) != coarse.ids[:, None, :, None]) & fine_eligible):
        return Decision("rejected", ("structure-changed",))

    alpha_error = float(np.abs(fine.alpha.reshape(shape).mean(axis=(1, 3), dtype=np.float64) - coarse.alpha).max())
    if alpha_error > MAX_ALPHA_ERROR:
        return Decision("rejected", ("alpha-changed",), max_alpha_error=alpha_error)
    transparent = coarse.alpha < 1
    low_confidence = ~transparent & (coarse.confidence < MIN_CONFIDENCE)
    eligible = ~(transparent | low_confidence)
    if not eligible.any():
        return Decision("blocked", ("no-comparable-pixels",))
    blocks = fine.rgb.reshape((*shape, 3))
    reduced = blocks.mean(axis=(1, 3), dtype=np.float64)
    fine_samples, coarse_samples = reduced[eligible], coarse.rgb[eligible]
    wanted, got = (coarse_samples, fine_samples) if candidate_finer else (fine_samples, coarse_samples)
    error = np.abs(wanted - got)
    worst = float(error.max())
    clipped = int(np.count_nonzero((wanted < 1 - MAX_COLOUR_ERROR) & (got >= 1)))
    invented, lost = 0.0, None
    if scale > 1:
        peak, clipped_fine = _fine_detail(fine.rgb, reduced, fine_eligible.reshape((fine_h, fine_w)), scale, coarse.rgb if candidate_finer else None)
        if candidate_finer:
            invented, clipped = peak, clipped_fine
        else:
            lost = peak
    reasons = tuple(
        note
        for tripped, note in (
            (clipped > 0, "new-clipping"),
            (worst > MAX_COLOUR_ERROR, "regional-colour-error"),
            (invented > MAX_UNVERIFIED_DETAIL, "unverified-detail"),
            (lost is not None and lost > MAX_LOST_NATIVE_DETAIL, "native-detail-lost"),
        )
        if tripped
    )
    return Decision(
        "rejected" if reasons else "accepted",
        reasons,
        "reference-band-only" if lost is None else "candidate-band-only",
        int(eligible.sum()),
        int(transparent.sum()),
        int(low_confidence.sum()),
        worst,
        float(error.mean()),
        invented,
        clipped,
        alpha_error,
        float(np.abs(reduced[transparent] - coarse.rgb[transparent]).max()) if transparent.any() else None,
        float(np.abs(reduced[low_confidence] - coarse.rgb[low_confidence]).max()) if low_confidence.any() else None,
        lost,
    )
