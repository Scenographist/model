"""Steps from what other parts of the program already hold: the exact frames of a set of coordinates (#443), and the nodes of a glTF file."""

import math
from collections.abc import Sequence

from ...errors import need
from ..schema.model import Dimensions
from .chain import Place, Rigid


def steps(d: Dimensions) -> list[Rigid]:
    """One step for each frame whose place in its parent is known. A pixel of a scan is then carried like any other point.

    Routes are not among them: a set of coordinates knows the station of a stop, and not the corners in between.
    """
    out = []
    for f in d.frames.values():
        if f.step is None or f.parent is None:
            continue
        above = d.frames[f.parent].axes
        axes = tuple(tuple(float(sign) if a == to else 0.0 for a in above) for to, sign in (f.step.axes[own] for own in f.axes))
        origin = tuple(float(f.step.origin[a]) for a in above)
        # The digest of the whole set: whoever changes one frame of it makes all of its steps new.
        out.append(Rigid(f.id, f.id, f.parent, axes, float(f.step.scale), origin, d.digest()))
    return out


def turned(quaternion: Sequence[float]) -> tuple[Place, Place, Place]:
    """The axes of a glTF rotation `x, y, z, w`."""
    need(len(quaternion) == 4 and all(math.isfinite(v) for v in quaternion), "STEP_REFUSED", "a rotation has four numbers")
    need(abs(math.hypot(*quaternion) - 1) <= 1e-6, "STEP_REFUSED", "a rotation that also stretches")
    long = math.hypot(*quaternion)
    x, y, z, w = (v / long for v in quaternion)
    return (
        (1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w)),
        (2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w)),
        (2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)),
    )


def node(id: str, parent: str, translation: Place, rotation: Sequence[float], scale: Sequence[float], *, input: str) -> Rigid:
    """A node of a glTF file inside its parent. The frame is `gltf:<id>`, and never the world, which holds the positions of the product."""
    need(len(set(scale)) == 1 and len(scale) == 3, "SCALE_REFUSED", "a node that stretches is no turn and shift; not supported")
    return Rigid(f"node:{id}", f"gltf:{id}", parent, turned(rotation), scale[0], translation, input)
