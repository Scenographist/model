"""Writes the smallest wall that can leak: two triangles that share a side, and rays whose answer is known (#238).

    cd ml && PYTHONPATH=src python -m tests.scientific.make_seam

Whether a ray is blocked is worked out in fractions from the 64-bit numbers in the file, so the answers have no rounding.
"""

import json
from fractions import Fraction
from itertools import pairwise, product
from pathlib import Path
from typing import Any

type Point = list[float]

FILE = Path(__file__).parents[3] / "native/crates/sceno-simulation/tests/seam.json"
# One wall that lies level at a height with no exact binary form, and one that leans.
WALLS = {
    "level": [[0.12, 2.0999999999999996, 1.2799999999999998], [1.12, 2.0999999999999996, 1.2799999999999998], [1.12, 2.0999999999999996, 2.28], [0.12, 2.0999999999999996, 2.28]],
    "leaning": [[-0.3, 0.1, 0.7], [0.9, 0.4, 1.1], [0.7, 1.7, 0.2], [-0.5, 1.4, -0.2]],
}


def cross(a: list[Fraction], b: list[Fraction]) -> list[Fraction]:
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]


def dot(a: list[Fraction], b: list[Fraction]) -> Fraction:
    return sum((x * y for x, y in zip(a, b, strict=True)), Fraction(0))


def sub(a: list[Fraction], b: list[Fraction]) -> list[Fraction]:
    return [x - y for x, y in zip(a, b, strict=True)]


def meets(start: Point, end: Point, triangle: list[Point]) -> bool:
    """Whether the open segment meets the closed triangle, without rounding."""
    a, b = [Fraction(v) for v in start], [Fraction(v) for v in end]
    p = [[Fraction(v) for v in corner] for corner in triangle]
    normal, way = cross(sub(p[1], p[0]), sub(p[2], p[0])), sub(b, a)
    slope = dot(normal, way)
    if slope == 0:
        return False
    t = dot(normal, sub(p[0], a)) / slope
    if not 0 < t < 1:
        return False
    at = [x + t * w for x, w in zip(a, way, strict=True)]
    sides = [dot(normal, cross(sub(q, r), sub(at, r))) for r, q in pairwise([*p, p[0]])]
    return all(s >= 0 for s in sides)


def seam() -> dict[str, Any]:
    walls = []
    for name, (a, b, c, d) in WALLS.items():
        rays: list[dict[str, Any]] = []

        def ray(kind: str, u: float, v: float, way: Point, before: float, after: float, corners: tuple[Point, ...] = (a, b, d), rays: list[dict[str, Any]] = rays) -> None:
            """Through the place u along a-b and v along a-d of the wall, from `before` on one side to `after` on the other."""
            o, right, up = corners
            q = [x + u * (y - x) + v * (z - x) for x, y, z in zip(o, right, up, strict=True)]
            start, end = [x - before * w for x, w in zip(q, way, strict=True)], [x + after * w for x, w in zip(q, way, strict=True)]
            blocked = meets(start, end, [a, b, c]) or meets(start, end, [a, c, d])
            rays.append({"kind": kind, "from": start, "to": end, "blocked": blocked})

        ways = [[0.0, 1.0, 0.0], [0.6, 1.0, -0.3], [-0.2, -1.0, 0.45], [2.0, 0.25, 1.0]]
        for way, s in product(ways, (0.01, 1 / 3, 0.5, 0.77, 0.99)):
            ray("on the shared side", s, s, way, 1.7, 0.9)
        for way, off, sign in product(ways, (1e-16, 1e-15, 1e-12, 1e-9, 1e-6, 1e-3), (1, -1)):
            ray("beside the shared side", 0.4 + sign * off, 0.4, way, 1.7, 0.9)
        for way, off in product(ways, (1e-9, 1e-6, 1e-3)):
            ray("just inside the border", 1 - off, 0.4, way, 1.7, 0.9)
            ray("just outside the border", 1 + off, 0.4, way, 1.7, 0.9)
        for way in ways:
            ray("lamp in front of the wall", 0.5, 0.5, way, 1.7, -0.01)
            ray("point behind the wall", 0.5, 0.5, way, -0.01, 0.9)
            ray("past the wall", 1.4, 0.4, way, 1.7, 0.9)
        walls.append({"name": name, "corners": [a, b, c, d], "rays": rays})
    return {"schema": "sceno.model.seam/v1", "evidence": "synthetic", "triangles": [[0, 1, 2], [0, 2, 3]], "walls": walls}


if __name__ == "__main__":
    FILE.write_text(json.dumps(seam(), indent=None, separators=(",", ":")) + "\n", "utf-8")
