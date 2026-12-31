"""Scene-linear compositing of registered, bounded CPU review passes."""

from collections.abc import Mapping
from dataclasses import dataclass
from math import isfinite

import numpy as np
from numpy.typing import NDArray

MAX_NODES = 16
MAX_PIXELS = 65_536
MAX_WORK = 2_097_152
MAX_MASKS = 16
Array = NDArray[np.float64]


@dataclass(frozen=True, kw_only=True)
class Registration:
    take: str
    scene: str
    camera: str
    pose: str
    frame: int
    height: int
    width: int
    depth_unit: str = "m"
    transfer: str = "scene-linear"


@dataclass(frozen=True, kw_only=True)
class Plane:
    registered: Registration
    samples: Array


@dataclass(frozen=True, kw_only=True)
class Picture:
    registered: Registration
    rgb: Plane
    depth: Plane
    transmission: Plane
    protected: Plane
    masks: Mapping[str, Plane]


@dataclass(frozen=True, kw_only=True)
class Pass:
    id: str
    operation: str
    parent: str
    opacity: float
    depth_m: float
    mask: str
    rgb: tuple[float, float, float]
    seed: int


@dataclass(frozen=True, kw_only=True)
class Graph:
    registrations: tuple[Registration, ...]
    nodes: tuple[Pass, ...]
    output: str


@dataclass(frozen=True, kw_only=True)
class Composite:
    registered: Registration
    rgb: Array
    passes: tuple[tuple[str, Array], ...]


def read_pass(raw: Mapping[str, object]) -> Pass:
    """Parse a closed descriptor. Only the predefined operations have execution paths."""
    if raw.keys() != {"id", "operation", "parent", "opacity", "depth_m", "mask", "rgb", "seed"}:
        raise ValueError("unknown or missing effect fields")
    id_, op, parent, mask = raw["id"], raw["operation"], raw["parent"], raw["mask"]
    rgb, opacity, depth, seed = raw["rgb"], raw["opacity"], raw["depth_m"], raw["seed"]
    if not all(isinstance(s, str) and 0 < len(s) <= 100 for s in (id_, op, parent, mask)):
        raise ValueError("effect identifiers")
    if not isinstance(rgb, (list, tuple)) or len(rgb) != 3 or not all(type(v) in {int, float} for v in rgb):
        raise ValueError("effect color must have three numeric components")
    if type(seed) is not int or type(opacity) not in {int, float} or type(depth) not in {int, float}:
        raise ValueError("effect parameters")
    red, green, blue = rgb
    return Pass(
        id=str(id_),
        operation=str(op),
        parent=str(parent),
        opacity=float(str(opacity)),
        depth_m=float(str(depth)),
        mask=str(mask),
        rgb=(float(red), float(green), float(blue)),
        seed=int(str(seed)),
    )


def _path(graph: Graph) -> tuple[Pass, ...]:
    if len(graph.nodes) > MAX_NODES or not 1 <= len(graph.registrations) <= 120:
        raise ValueError("effect graph budget")
    nodes = {node.id: node for node in graph.nodes}
    if len(nodes) != len(graph.nodes) or "reference" in nodes:
        raise ValueError("ambiguous effect identity")
    for node in graph.nodes:
        if node.operation not in {"over", "haze", "particles"} or node.parent not in (nodes.keys() | {"reference"}):
            raise ValueError("unknown operation or parent")
        if (
            not 0 <= node.opacity <= 1
            or not 0 < node.depth_m <= 10_000
            or not 0 <= node.seed <= 2**32 - 1
            or len(node.rgb) != 3
            or any(not isfinite(c) or not 0 <= c <= 16 for c in node.rgb)
        ):
            raise ValueError("effect parameter bounds")
    sequence = []
    current = graph.output
    seen = set()
    while current != "reference":
        if current in seen or current not in nodes:
            raise ValueError("cyclic graph or missing output")
        seen.add(current)
        node = nodes[current]
        sequence.append(node)
        current = node.parent
    if len(seen) != len(nodes):
        raise ValueError("unreferenced effect nodes")
    return tuple(reversed(sequence))


def _planes(graph: Graph, pictures: tuple[Picture, ...], path: tuple[Pass, ...]) -> None:
    registrations = graph.registrations
    if len(registrations) != len(pictures):
        raise ValueError("dropped or duplicated frame")
    first = registrations[0]
    shape = first.height, first.width
    if min(shape) < 1 or shape[0] * shape[1] > MAX_PIXELS or len(registrations) * shape[0] * shape[1] * (1 + len(path)) > MAX_WORK:
        raise ValueError("effect texture or work budget")
    if not first.take or not first.scene or not first.camera or first.frame < 0:
        raise ValueError("incomplete frame identity")
    for i, (registered, picture) in enumerate(zip(registrations, pictures, strict=True)):
        if (
            (registered.take, registered.scene, registered.camera) != (first.take, first.scene, first.camera)
            or registered != picture.registered
            or not registered.pose
            or registered.frame != first.frame + i
            or (registered.height, registered.width) != shape
            or registered.depth_unit != "m"
            or registered.transfer != "scene-linear"
        ):
            raise ValueError("mismatched frame registration or transfer")
        mask_names = {node.mask for node in path}
        if len(picture.masks) > MAX_MASKS or not mask_names <= picture.masks.keys():
            raise ValueError("missing mask or mask budget")
        planes = [(picture.rgb, (*shape, 3), 0.0, 16.0), (picture.depth, shape, 1e-6, 10_000.0)]
        planes.extend((plane, shape, 0.0, 1.0) for plane in (picture.transmission, picture.protected, *picture.masks.values()))
        for plane, dimensions, low, high in planes:
            if plane.registered != registered or plane.samples.shape != dimensions or plane.samples.dtype != np.dtype("float64"):
                raise ValueError("plane registration does not match frame")
            if not np.isfinite(plane.samples).all() or plane.samples.min() < low or plane.samples.max() > high:
                raise ValueError("plane samples out of bounds")


def composite(graph: Graph, pictures: tuple[Picture, ...], *, enabled: bool = True, reduced_motion: bool = False) -> tuple[Composite, ...]:
    """Validate all passes and frames atomically before allocating output buffers."""
    path = _path(graph)
    _planes(graph, pictures, path)
    output = []
    for picture in pictures:
        rgb = picture.rgb.samples
        passes = []
        for node in path if enabled else ():
            opacity = node.opacity * picture.masks[node.mask].samples * (1 - picture.protected.samples)
            visible = np.where(picture.depth.samples >= node.depth_m, 1, picture.transmission.samples)
            opacity *= visible
            if node.operation == "haze":
                opacity *= np.minimum(picture.depth.samples / node.depth_m, 1)
            if node.operation == "particles":
                frame = graph.registrations[0].frame if reduced_motion else picture.registered.frame
                rng = np.random.default_rng([node.seed, frame])
                opacity *= rng.random(opacity.shape) < 0.125
            rgb = rgb * (1 - opacity[..., None]) + np.asarray(node.rgb) * opacity[..., None]
            passes.append((node.id, rgb))
        output.append(Composite(registered=picture.registered, rgb=rgb, passes=tuple(passes)))
    return tuple(output)
