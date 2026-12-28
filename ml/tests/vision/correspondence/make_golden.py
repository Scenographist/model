"""Works out where a pixel of one camera is in another, in fractions, and writes the golden answers.

    python3 -m tests.vision.correspondence.make_golden ../contracts/vision/correspondence.v1.json      from ml/

It uses nothing of the package: a ray meets six half spaces per box, and a place is hidden if a box cuts the line to it.
The cameras are turned by whole-number triangles, such as 7, 24, 25, so that no root and no sine is needed. Boxes with a
turn are set straight, for the same reason, and the tests ask about the scene with straight boxes too.
"""

import json
import sys
from fractions import Fraction as F
from pathlib import Path
from typing import Any

type Vec = tuple[F, F, F]


def dot(a: Vec, b: Vec) -> F:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def rotation(view: dict[str, Any]) -> tuple[Vec, Vec, Vec]:
    """Right, up and back in the world: first down or up by `pitch`, then about +Y by `yaw`."""
    (s, c, h), (u, v, k) = view["yaw"], view["pitch"]
    if s * s + c * c != h * h or u * u + v * v != k * k:
        raise ValueError("not a triangle with a right angle")
    sy, cy, sp, cp = F(s, h), F(c, h), F(u, k), F(v, k)
    return (cy, F(0), -sy), (sy * sp, cp, cy * sp), (sy * cp, -sp, cy * cp)


def boxes(scene: dict[str, Any]) -> list[tuple[int, Vec, Vec]]:
    out = []
    for o in scene["objects"]:
        for b in o["boxes"]:
            low, high = zip(
                *((F(str(c)) - F(str(s)) / 2, F(str(c)) + F(str(s)) / 2) for c, s in zip(b["center"], b["size"], strict=True)), strict=True
            )
            out.append((o["id"], low, high))
    return out


def meets(eye: Vec, ray: Vec, low: Vec, high: Vec) -> tuple[F, F] | None:
    near, far = F(0), F(10**6)
    for e, r, a, b in zip(eye, ray, low, high, strict=True):
        if r == 0:
            if not a <= e <= b:
                return None
            continue
        t = sorted(((a - e) / r, (b - e) / r))
        near, far = max(near, t[0]), min(far, t[1])
    return (near, far) if near <= far else None


def ask(scene: dict[str, Any], a: dict[str, Any], b: dict[str, Any], column: int, row: int) -> dict[str, Any]:
    right, up, back = rotation(a)
    eye: Vec = tuple(F(v) for v in a["eye"])  # type: ignore[assignment]
    f, x, y = F(a["focal"]), F(2 * column + 1, 2) - 160, 120 - F(2 * row + 1, 2)
    ray: Vec = tuple(right[i] * x / f + up[i] * y / f - back[i] for i in range(3))  # type: ignore[assignment]
    hits = sorted((m[0], i) for i, low, high in boxes(scene) if (m := meets(eye, ray, low, high)))
    here: dict[str, Any] = {"from": a["id"], "to": b["id"], "column": column, "row": row}
    if not hits:
        return {**here, "outcome": "NOTHING_THERE"}
    depth, owner = hits[0]
    place: Vec = tuple(e + depth * r for e, r in zip(eye, ray, strict=True))  # type: ignore[assignment]
    here |= {"object": owner, "depth": str(depth), "world": [str(v) for v in place]}
    right, up, back = rotation(b)
    other: Vec = tuple(F(v) for v in b["eye"])  # type: ignore[assignment]
    line: Vec = tuple(p - e for p, e in zip(place, other, strict=True))  # type: ignore[assignment]
    away = -dot(line, back)
    if away <= F(1, 10):
        return {**here, "outcome": "outside"}
    f = F(b["focal"])
    to = (160 + f * dot(line, right) / away, 120 - f * dot(line, up) / away)
    if not (0 <= to[0] < 320 and 0 <= to[1] < 240):
        return {**here, "outcome": "outside"}
    # A box in front cuts the line before its end. The last thousandth of the way belongs to the surface itself.
    front = sorted((m[0], i) for i, low, high in boxes(scene) if (m := meets(other, line, low, high)) and m[0] < F(999, 1000))
    here |= {"lands": [str(to[0]), str(to[1])], "landsDepth": str(away)}
    return {**here, "outcome": "hidden", "by": front[0][1]} if front else {**here, "outcome": "seen"}


def golden(contract: dict[str, Any], scenes: dict[str, Any]) -> list[dict[str, Any]]:
    rows = []
    for part in contract["golden"]["scenes"]:
        views = {v["id"]: v for v in part["views"]}
        for a, b in part["pairs"]:
            for column, row in contract["golden"]["pixels"]:
                rows.append({"scene": part["scene"], **ask(scenes[part["scene"]], views[a], views[b], column, row)})
    return rows


def main(path: Path) -> None:
    contract = json.loads(path.read_text())
    scenes = {s["id"]: s for s in json.loads(path.with_name("registered-scene.v1.json").read_text())["scenes"]}
    rows = golden(contract, scenes)
    contract["golden"]["answers"] = []
    text = json.dumps(contract, indent=1)
    lines = ",\n".join("   " + json.dumps(r) for r in rows)
    path.write_text(text.replace('"answers": []', '"answers": [\n' + lines + "\n  ]") + "\n")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
