"""Allocation-free output planning for explicitly named delivery formats."""

from dataclasses import dataclass
from fractions import Fraction
from math import ceil, floor
from typing import Literal

from ...errors import need

COMPARISON_PIXELS = 4096 * 2304  # Model render-manifest/v1; this planner does not change it.
MAX_AXIS = 2**31 - 1
MAX_EXACT = 2**53 - 1
PRESETS = {
    "hd": (1920, 1080),
    "uhd": (3840, 2160),
    "dci": (4096, 2160),
    "portrait": (1080, 1920),
    "square": (1080, 1080),
    "8k": (7680, 4320),
    "360": (4096, 2048),
}
CUSTOM = frozenset({"custom", "led", "projection", "xr"})


def _positive(value: object, limit: int = MAX_AXIS) -> bool:
    return type(value) is int and 0 < value <= limit


@dataclass(frozen=True)
class Raster:
    width: int
    height: int
    pixel_aspect: Fraction = Fraction(1)

    def __post_init__(self) -> None:
        need(_positive(self.width) and _positive(self.height), "RASTER_REFUSED", "each axis must be a positive whole number")
        need(self.width * self.height <= MAX_EXACT, "RASTER_REFUSED", "pixel count exceeds the exact interchange range")
        need(
            isinstance(self.pixel_aspect, Fraction) and 0 < self.pixel_aspect.numerator <= MAX_AXIS and self.pixel_aspect.denominator <= MAX_AXIS,
            "RASTER_REFUSED",
            "pixel aspect must be a bounded positive ratio",
        )

    @property
    def aspect(self) -> Fraction:
        return Fraction(self.width, self.height) * self.pixel_aspect


@dataclass(frozen=True)
class Rect:
    x: Fraction
    y: Fraction
    width: Fraction
    height: Fraction

    def inside(self, other: "Rect") -> bool:
        return (
            min(self.width, self.height) > 0
            and other.x <= self.x <= self.x + self.width <= other.x + other.width
            and other.y <= self.y <= self.y + self.height <= other.y + other.height
        )


@dataclass(frozen=True)
class Print:
    """Physical dimensions in inches. A scale of 50 maps world inches to paper inches."""

    width: Fraction
    height: Fraction
    ppi: int
    dpi: int | None = None
    scale: int = 1

    def __post_init__(self) -> None:
        need(
            all(isinstance(size, Fraction) and 0 < size <= MAX_AXIS for size in (self.width, self.height))
            and _positive(self.ppi)
            and _positive(self.scale)
            and (self.dpi is None or _positive(self.dpi)),
            "PRINT_REFUSED",
            "print dimensions, ppi, dpi and scale must be positive",
        )


@dataclass(frozen=True)
class Intent:
    preset: str
    source: Raster | None
    fit: Literal["crop", "letterbox"]
    delivery: Raster | None = None
    rotation: Literal[0, 90, 180, 270] = 0
    aperture: Rect | None = None
    title_safe: Rect | None = None
    print_size: Print | None = None
    eyes: tuple[Raster, Raster] | None = None
    rate: Fraction = Fraction(24)
    codec: Literal["still", "yuv420"] = "still"
    colour: Literal["sRGB", "linear-Rec709", "Rec2020-PQ"] = "sRGB"
    bit_depth: Literal[8, 10, 16, 32] = 8
    source_bit_depth: Literal[8, 10, 16, 32] = 8
    working_bit_depth: Literal[8, 10, 16, 32] = 32
    layers: int = 1
    samples: int = 1
    buffers: int = 2


@dataclass(frozen=True)
class ValidatedProfile:
    source: Raster
    aperture: Rect
    oriented: Raster
    crop: Rect
    content: Rect
    delivery: Raster
    preview: Raster | None
    eyes: tuple[Raster, Raster] | None
    rotation: int
    fit: str
    codec: str
    title_safe: Rect | None
    rate: Fraction
    colour: str
    bit_depth: int
    source_bit_depth: int
    working_bit_depth: int
    native_samples: tuple[int, int]
    enlarged: bool
    paper_inches: tuple[Fraction, Fraction] | None
    print_size: Print | None
    peak_bytes: int

    @property
    def working(self) -> Raster:
        return self.delivery


@dataclass(frozen=True)
class Decision:
    status: Literal["supported", "needs-clarification", "requires-measured-capacity", "infeasible"]
    reasons: tuple[str, ...]
    profile: ValidatedProfile | None = None


def _bounds(raster: Raster) -> Rect:
    return Rect(Fraction(0), Fraction(0), Fraction(raster.width), Fraction(raster.height))


def _centred(outer: Rect, width: Fraction, height: Fraction) -> Rect:
    return Rect(outer.x + (outer.width - width) / 2, outer.y + (outer.height - height) / 2, width, height)


def _fit(source: Raster, delivery: Raster, fit: str) -> tuple[Rect, Rect]:
    src, dst = _bounds(source), _bounds(delivery)
    if fit == "crop":
        width = min(src.width, src.height * delivery.aspect / source.pixel_aspect)
        height = width * source.pixel_aspect / delivery.aspect
        return _centred(src, width, height), dst
    width = min(dst.width, dst.height * source.aspect / delivery.pixel_aspect)
    height = width * delivery.pixel_aspect / source.aspect
    return src, _centred(dst, width, height)


def plan(
    intent: Intent,
    *,
    approved: frozenset[str] = frozenset(),
    byte_budget: int = COMPARISON_PIXELS * 16,
) -> Decision:
    """Return a planning decision. Approval and byte budgets come from the caller."""
    name, source = intent.preset, intent.source
    need(
        intent.fit in ("crop", "letterbox")
        and type(intent.rotation) is int
        and intent.rotation in (0, 90, 180, 270)
        and isinstance(intent.rate, Fraction)
        and 0 < intent.rate <= 1000
        and intent.codec in ("still", "yuv420")
        and intent.colour in ("sRGB", "linear-Rec709", "Rec2020-PQ")
        and all(type(depth) is int and depth in (8, 10, 16, 32) for depth in (intent.bit_depth, intent.source_bit_depth, intent.working_bit_depth))
        and all(_positive(value) for value in (intent.layers, intent.samples, intent.buffers))
        and _positive(byte_budget, MAX_EXACT),
        "PROFILE_REFUSED",
        "invalid fit, rotation, rate, colour, codec or buffer budget",
    )
    if name not in PRESETS and name not in CUSTOM and name != "print":
        return Decision("needs-clarification", ("name-an-exact-delivery-profile",))
    if source is None:
        return Decision("needs-clarification", ("source-density-unknown",))
    aperture = intent.aperture or _bounds(source)
    need(
        aperture.inside(_bounds(source))
        and all(isinstance(v, Fraction) and v.denominator == 1 for v in (aperture.x, aperture.y, aperture.width, aperture.height)),
        "APERTURE_REFUSED",
        "the aperture must be a whole sample rectangle inside the source",
    )
    w, h = int(aperture.width), int(aperture.height)
    turned = intent.rotation in (90, 270)
    oriented = Raster(h, w, 1 / source.pixel_aspect) if turned else Raster(w, h, source.pixel_aspect)

    paper = None
    if name == "print":
        options = intent.print_size
        if options is None:
            return Decision("needs-clarification", ("print-size-and-ppi-required",))
        paper = (options.width / options.scale, options.height / options.scale)
        axes = [ceil(side * options.ppi) for side in paper]
        if max(axes) > MAX_AXIS or axes[0] * axes[1] > MAX_EXACT:
            return Decision("infeasible", ("print-raster-overflow",))
        delivery = Raster(axes[0], axes[1])
    elif name in PRESETS:
        delivery = Raster(*PRESETS[name])
        if intent.delivery is not None and intent.delivery != delivery:
            return Decision("needs-clarification", ("preset-and-delivery-disagree",))
    elif intent.delivery is None:
        return Decision("needs-clarification", ("active-delivery-raster-required",))
    else:
        delivery = intent.delivery

    eyes = intent.eyes
    if name == "xr" and (eyes is None or len(eyes) != 2 or any(eye != delivery for eye in eyes)):
        return Decision("infeasible", ("eye-mismatch",))
    if name != "xr" and eyes is not None:
        return Decision("needs-clarification", ("eye-views-require-xr",))
    if name == "360" and (oriented.aspect != 2 or delivery.aspect != 2):
        return Decision("infeasible", ("panorama-aspect",))
    if intent.codec == "yuv420" and (delivery.width % 2 or delivery.height % 2):
        return Decision("infeasible", ("codec-needs-even-axes",))

    crop, content = _fit(oriented, delivery, intent.fit)
    view_count = 2 if name == "xr" else 1
    source_bytes = source.width * source.height * ceil(intent.source_bit_depth / 8)
    working_bytes = ceil(intent.working_bit_depth / 8) * intent.layers * intent.samples * intent.buffers
    target_bytes = delivery.width * delivery.height * (working_bytes + ceil(intent.bit_depth / 8))
    size = 4 * view_count * (source_bytes + target_bytes)
    if size > MAX_EXACT:
        return Decision("infeasible", ("allocation-estimate-overflow",))
    fits_comparison = delivery.width * delivery.height * view_count <= COMPARISON_PIXELS
    profile = ValidatedProfile(
        source,
        aperture,
        oriented,
        crop,
        content,
        delivery,
        delivery if fits_comparison and size <= byte_budget else None,
        eyes,
        intent.rotation,
        intent.fit,
        intent.codec,
        intent.title_safe,
        intent.rate,
        intent.colour,
        intent.bit_depth,
        intent.source_bit_depth,
        intent.working_bit_depth,
        (floor(crop.width), floor(crop.height)),
        content.width > crop.width or content.height > crop.height,
        paper,
        intent.print_size,
        size,
    )
    if intent.title_safe is not None and not intent.title_safe.inside(crop):
        return Decision("needs-clarification", ("title-cropped",), profile)
    reasons = tuple(
        r
        for bad, r in (
            (not fits_comparison, "comparison-pixel-limit"),
            (size > byte_budget, "allocation-budget"),
            (intent.colour == "Rec2020-PQ", "hdr-route-unqualified"),
        )
        if bad
    )
    if reasons:
        return Decision("requires-measured-capacity", reasons, profile)
    if name not in approved:
        return Decision("needs-clarification", ("profile-unapproved",), profile)
    if profile.enlarged:
        return Decision("needs-clarification", ("source-below-delivery-detail",), profile)
    return Decision("supported", (), profile)
