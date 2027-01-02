"""World- and image-frame summaries from registered source fragments."""

import math
from collections.abc import Mapping
from typing import Any

import numpy as np

from ...canonical import Json, parse_json, sha256_hex
from ...errors import Refusal, need
from ...evaluation.registered_scene import Capture, check_capture
from ...vision.compare import WINDOW, Picture, compare
from ..schema import ExposureContext
from ..schema.wire import HEX, choice, fields, integer, items, token
from .contract import Reading, Source, error_band, observed, point, scalar, unknown, vector

MAX_PIXELS = 4096
MAX_LINES = 64
WEIGHTS = (0.2126, 0.7152, 0.0722)


def space(raw: object, source: Source) -> dict[str, Reading]:
    data = fields(raw, "shape sizeM sizeErrorM")
    names = ("enclosureVolume", "enclosureProportion", "enclosureWidth", "enclosureHeight", "enclosureDepth")
    shape = choice(data["shape"], ("rectangular-enclosure", "unsupported"))
    if shape == "unsupported":
        need(data["sizeM"] is data["sizeErrorM"] is None, "FEATURE_SHAPE", "unsupported enclosure carries no dimensions")
        return dict.fromkeys(names, unknown("unsupported"))
    size = vector(data["sizeM"], 3, 0.001, 1e4)
    if source.calibration_sha256 is None:
        return dict.fromkeys(names, unknown("uncalibrated"))
    errors = None if data["sizeErrorM"] is None else vector(data["sizeErrorM"], 3, 0, 1e4)
    bounds = None
    if errors is not None:
        low = tuple(x - e for x, e in zip(size, errors, strict=True))
        high = tuple(x + e for x, e in zip(size, errors, strict=True))
        need(min(low) > 0, "FEATURE_RANGE", "enclosure uncertainty must preserve positive dimensions")
        bounds = low, high
    axes = {
        axis: observed(size[i], "rectangular-interior", None if bounds is None else (bounds[0][i], bounds[1][i])) for i, axis in enumerate(names[2:])
    }
    return {
        **axes,
        "enclosureVolume": observed(
            math.prod(size),
            "rectangular-interior",
            None if bounds is None else (math.prod(bounds[0]), math.prod(bounds[1])),
        ),
        "enclosureProportion": observed(
            max(size) / min(size),
            "longest-over-shortest-interior-axis",
            None if bounds is None else (max(1.0, max(bounds[0]) / min(bounds[1])), max(bounds[1]) / min(bounds[0])),
        ),
    }


def _line_lengths(question: object) -> list[float]:
    asked = fields(question, "statements lines")
    items(asked["statements"], 0, 512)
    lengths = []
    eye = None
    for raw in items(asked["lines"], 1, MAX_LINES):
        line = fields(raw, "from to ends")
        start = point(line["from"])
        if eye is None:
            eye = start
        need(start == eye, "FEATURE_SCOPE", "sight samples must share one station origin")
        for end in items(line["ends"], 0, 16):
            token(end)
        lengths.append(math.dist(start, point(line["to"])))
    need(min(lengths) > 1e-6, "FEATURE_RANGE", "a sightline must be nonempty")
    return lengths


def sight(raw: object, source: Source, context: ExposureContext) -> dict[str, Reading]:
    data = fields(raw, "viewSha256 question answer distanceErrorM")
    view = token(data["viewSha256"], HEX)
    question = data["question"]
    need(isinstance(question, str), "FEATURE_SHAPE", "native query bytes must be UTF-8 text")
    try:
        question_digest = sha256_hex(question)
    except UnicodeEncodeError:
        raise Refusal("FEATURE_SHAPE", "the native query is not UTF-8") from None
    lengths = _line_lengths(parse_json(question, 48 * 1024))
    got = fields(data["answer"], "schema projectId sceneId of question lines")
    of = fields(got["of"], "revision sceneDigest viewDigest")
    need(
        (got["schema"], got["projectId"], got["sceneId"], got["question"])
        == ("sceno.model.scene-sight/v1", context.project_id, context.scene_id, question_digest)
        and (integer(of["revision"]), of["sceneDigest"], of["viewDigest"]) == (context.revision, context.take_sha256, view),
        "FEATURE_SCOPE",
        "native visibility belongs to another request, take or view",
    )
    visible = []
    undecided = False
    for line, length in zip(items(got["lines"], len(lengths), len(lengths)), lengths, strict=True):
        result = fields(line, "verdict complete met")
        verdict = choice(result["verdict"], ("visible", "occluded", "unknown"))
        items(result["met"], 0, 256)
        need(type(result["complete"]) is bool, "FEATURE_SHAPE", "native completeness must be explicit")
        if verdict == "visible" and result["complete"]:
            visible.append(length)
        elif verdict != "occluded":
            undecided = True
    if undecided:
        return {
            "sightlineVisibility": unknown("indeterminate"),
            "sightlineEnclosure": unknown("indeterminate"),
            "clearSightlineDepth": unknown("indeterminate"),
        }
    share = len(visible) / len(lengths)
    depth = max(visible, default=None)
    if source.calibration_sha256 is None:
        depth_reading = unknown("uncalibrated")
    elif depth is None:
        depth_reading = unknown("insufficient-samples")
    else:
        depth_reading = observed(depth, "furthest-confirmed-visible-target", error_band(depth, data["distanceErrorM"]))
    return {
        "sightlineVisibility": observed(share, "native-clear-share-of-supplied-rays"),
        "sightlineEnclosure": observed(1 - share, "native-blocked-share-of-supplied-rays"),
        "clearSightlineDepth": depth_reading,
    }


def materials(raw: object, source: Source) -> dict[str, Reading]:
    data = fields(raw, "surfaces")
    surfaces = items(data["surfaces"], 1, 128)
    reflectance, roughness, categories = [], [], set()
    for entry in surfaces:
        row = fields(entry, "kind reflectance roughness")
        categories.add(choice(row["kind"], ("textile", "timber", "metal", "glass", "mineral", "polymer", "other")))
        if row["reflectance"] is not None:
            reflectance.append(scalar(row["reflectance"], 0, 1))
        if row["roughness"] is not None:
            roughness.append(scalar(row["roughness"], 0, 1))
    if source.basis == "physically-measured" and source.calibration_sha256 is None:
        return {
            "materialCategories": observed(tuple(sorted(categories)), "declared-material-classes"),
            "materialReflectanceContrast": unknown("uncalibrated"),
            "materialRoughness": unknown("uncalibrated"),
        }
    return {
        "materialCategories": observed(tuple(sorted(categories)), "declared-material-classes"),
        "materialReflectanceContrast": observed(max(reflectance) - min(reflectance), "provided-reflectance-range")
        if len(reflectance) == len(surfaces) >= 2
        else unknown("insufficient-samples"),
        "materialRoughness": observed(math.fsum(roughness) / len(roughness), "mean-linear-pbr-roughness-parameter")
        if len(roughness) == len(surfaces)
        else unknown("insufficient-samples"),
    }


def image(raw: object, source: Source) -> dict[str, Reading]:
    data = fields(raw, "size rgbKind colorSpace rgb depthM depthErrorM horizonRow")
    w, h = (integer(v, 1) for v in items(data["size"], 2, 2))
    need(w * h <= MAX_PIXELS, "FEATURE_LIMIT", "too many registered image samples")
    color_space = choice(data["colorSpace"], ("linear-srgb", "srgb", "unsupported"))
    kind = choice(data["rgbKind"], ("base", "lit"))
    rgb = data["rgb"]
    out: dict[str, Reading] = {}
    if rgb is not None:
        values = np.asarray([vector(p, 3, 0, 1) for p in items(rgb, w * h, w * h)])
        if color_space == "unsupported":
            out = {key: unknown("unsupported") for key in ("linearRed", "linearGreen", "linearBlue", "relativeImageContrast")}
        else:
            if color_space == "srgb":
                values = np.where(values <= 0.04045, values / 12.92, ((values + 0.055) / 1.055) ** 2.4)
            luma = values @ np.asarray(WEIGHTS)
            out = {
                key: observed(float(channel), f"{kind}-linear-srgb-mean")
                for key, channel in zip(
                    ("linearRed", "linearGreen", "linearBlue"),
                    values.mean(axis=0),
                    strict=True,
                )
            }
            out["relativeImageContrast"] = observed(float(luma.max() - luma.min()), f"{kind}-relative-luminance-range")
    if data["depthM"] is not None:
        depths = vector(data["depthM"], w * h, 0, 1e6)
        hits = sorted(depth for depth in depths if depth > 0)
        if source.calibration_sha256 is None:
            out["visualDepth"] = unknown("uncalibrated")
        elif hits:
            middle = (hits[(len(hits) - 1) // 2] + hits[len(hits) // 2]) / 2
            out["visualDepth"] = observed(middle, "median-positive-camera-z", error_band(middle, data["depthErrorM"]))
        else:
            out["visualDepth"] = unknown("insufficient-samples")
    if data["horizonRow"] is not None:
        out["projectedHorizon"] = observed(scalar(data["horizonRow"], 0, h) / h, "registered-centre-column-row-over-grid-height")
    return out


def transition(raw: object, source: Source, context: ExposureContext) -> Reading:
    data = fields(raw, "size previous current previousSha256 currentSha256")
    w, h = (integer(v, WINDOW) for v in items(data["size"], 2, 2))
    need(w * h <= MAX_PIXELS, "FEATURE_LIMIT", "too many registered transition samples")
    previous, current = (token(data[name], HEX) for name in ("previousSha256", "currentSha256"))
    need({previous, current} <= set(source.dependencies), "FEATURE_SCOPE", "both registered frames must be admitted dependencies")
    arrays = []
    for field in ("previous", "current"):
        pixels = [integer(sample) for sample in items(data[field], w * h, w * h)]
        need(max(pixels) <= 255, "FEATURE_RANGE", "a transition sample is an eight-bit luma code")
        arrays.append(np.asarray(pixels, dtype=np.uint8).reshape((h, w)))
    pictures = [Picture(context.take_sha256, context.revision, str(source.frame), source.artifact_sha256, a) for a in arrays]
    return observed(compare(pictures[0], pictures[1]).changed, "registered-share-of-luma-codes-changing-over-16-of-255")


def registered_image(
    scene: Mapping[str, Any],
    capture: Capture,
    *,
    depth_error_m: float | None = None,
    horizon_row: float | None = None,
) -> dict[str, Json]:
    """Sample existing registered linear-sRGB passes on a deterministic grid of at most 64²."""
    check_capture(scene, capture)
    width, height = min(64, capture.width), min(64, capture.height)
    x = (2 * np.arange(width) + 1) * capture.width // (2 * width)
    y = (2 * np.arange(height) + 1) * capture.height // (2 * height)
    cells = np.ix_(y, x)
    return {
        "size": (width, height),
        "rgbKind": capture.rgb_kind,
        "colorSpace": "linear-srgb",
        "rgb": None if capture.rgb is None else capture.rgb[cells].reshape((-1, 3)).tolist(),
        "depthM": None if capture.depth is None else capture.depth[cells].ravel().tolist(),
        "depthErrorM": depth_error_m,
        "horizonRow": None if horizon_row is None else horizon_row * height / capture.height,
    }
