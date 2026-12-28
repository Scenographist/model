"""A view that may be used: somebody has the right to, and its passes show the scene that they claim to show."""

import math
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, Literal

import numpy as np
from numpy.typing import NDArray

from ...canonical import digest_of, sha256_hex
from ...errors import Refusal, need
from ...evaluation.registered_scene import Capture, check_scene, evaluate, why_different

type Array = NDArray[Any]
type Surface = Literal["opaque", "mirror", "translucent"]
#: Asks for the digest of the record that permits a purpose now, or None. This package never makes one up.
type Right = Callable[[str], str | None]


@dataclass(frozen=True, slots=True)
class Noise:
    """One standard deviation of everything that may be off. A renderer's own passes have almost none."""

    #: Of a chosen place in the picture.
    pixels: float = 0.0
    depth_metres: float = 0.0
    #: Of the depth, as a part of it.
    depth_share: float = 0.0
    camera_metres: float = 0.0
    camera_radians: float = 0.0

    def __post_init__(self) -> None:
        values = (self.pixels, self.depth_metres, self.depth_share, self.camera_metres, self.camera_radians)
        need(all(math.isfinite(v) and v >= 0 for v in values), "NOISE_REFUSED", "a deviation is a number from 0 up")


@dataclass(frozen=True)
class View:
    """Passes of one camera at one revision. `depth` is None when the size of things is not known in metres."""

    scene: str
    revision: str
    sha256: str
    width: int
    height: int
    #: Focal length and the middle, in pixels of this picture.
    lens: tuple[float, float, float]
    #: Camera to world: three rows of three, and the place.
    turn: Array
    place: Array
    near: float
    depth: Array | None
    #: Number of the object at each pixel; 0 is nothing.
    object: Array
    names: Mapping[int, str]
    surfaces: Mapping[int, Surface]
    noise: Noise
    purpose: str
    grant: str

    def camera_sha256(self) -> str:
        return digest_of([list(self.lens), self.turn.tolist(), self.place.tolist(), self.width, self.height, self.near])


def view_of(
    scene: Mapping[str, Any], c: Capture, surfaces: Mapping[int, Surface], *, noise: Noise, purpose: str, grant: str, metric: bool = True
) -> View:
    """The view of a capture that was checked. Use `admit` for anything from outside."""
    k, camera, m = c.width / 320, scene["camera"], np.array(scene["camera"]["worldFromCamera"], dtype=float)
    if c.object is None:
        raise Refusal("NOT_REGISTERED", "nothing says which object a pixel shows")
    shown = digest_of([c.scene, c.revision, c.width, c.height, *(None if d is None else sha256_hex(d.tobytes()) for d in (c.depth, c.object))])
    return View(
        c.scene, c.revision, shown, c.width, c.height, (camera["fx"] * k, camera["cx"] * k, camera["cy"] * k), m[:3, :3], m[:3, 3],
        camera["near"], c.depth.astype(float) if metric and c.depth is not None else None, c.object,
        {o["id"]: o["name"] for o in scene["objects"]}, dict(surfaces), noise, purpose, grant,
    )  # fmt: skip


def admit(
    contract: Mapping[str, Any], scene: Mapping[str, Any], read: Callable[[], Capture], right: Right, *, purpose: str,
    surfaces: Mapping[int, Surface], noise: Noise = Noise(), metric: bool = True,
) -> View:  # fmt: skip
    """Asks for the right before `read` opens anything, and refuses passes that do not show this revision of this scene.

    A photo or a generated picture has no depth and no object numbers that agree with a scene, so it does not get in. How it
    names itself does not matter.
    """
    grant = right(purpose)
    need(grant is not None, "NOT_AUTHORIZED", f"nobody has permitted {purpose}")
    check_scene(scene)
    capture = read()
    found = evaluate(contract, scene, capture)["geometry"]
    if found["verdict"] == "incomplete":
        need(False, "NOT_REGISTERED", f"these passes can't be compared with the scene: {', '.join(found['gaps'])}")
    if found["verdict"] == "different":
        why = why_different(contract, scene, capture)
        need(False, "NOT_REGISTERED", f"these passes do not show the scene ({why['cause']}): {', '.join(found['codes'])}")
    return view_of(scene, capture, surfaces, noise=noise, purpose=purpose, grant=str(grant), metric=metric)
