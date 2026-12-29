"""Scenes of `contracts/evaluation/brief-grounding` and short ways to ask about them."""

import math
from collections.abc import Sequence
from dataclasses import replace
from typing import Any

import numpy as np

from scenographist_ml.brief_comparison.evaluate import scenes
from scenographist_ml.brief_comparison.ground import ground
from scenographist_ml.brief_comparison.intent import Brief, Grounded, Intent, revision
from scenographist_ml.data.scene import SceneObject, apply_ops

ASKED = "Move the case 0.5 m away from the locked pillar so the gap is 1 m."


def brief(text: str = ASKED, scene: str = "gallery", locale: str = "en", **more: Any) -> Brief:
    return replace(scenes()[scene], text=text, locale=locale, **more)


def thing(b: Brief, i: str, **more: Any) -> Brief:
    """The same brief with one object changed, in a scene that knows it."""
    scene = replace(b.scene, objects=tuple(replace(o, **more) if o.id == i else o for o in b.scene.objects))
    return replace(b, scene=scene, asked_at=revision(scene))


def one(text: str = ASKED, scene: str = "gallery", locale: str = "en", **more: Any) -> Intent:
    return only(ground(brief(text, scene, locale, **more)))


def only(g: Grounded) -> Intent:
    assert g.decision == "PROCEED", (g.code, g.message)
    (intent,) = g.intents
    return intent


def said(g: Grounded) -> tuple[str, str | None]:
    return g.decision, g.code


def verdict(text: str, scene: str = "gallery", locale: str = "en", **more: Any) -> tuple[str, str | None]:
    return said(ground(brief(text, scene, locale, **more)))


def place(intent: Intent) -> tuple[float, float, float]:
    """Where the operation puts the object."""
    assert intent.op is not None and isinstance(intent.op.value, tuple)
    return intent.op.value


def way(intent: Intent, scene: str) -> tuple[float, ...]:
    """How far the object goes along x, y and z."""
    assert intent.op is not None
    before = scenes()[scene].scene.by_id()[intent.op.target]
    return tuple(round(b - a, 6) + 0.0 for a, b in zip(before.position, place(intent), strict=True))


def after(b: Brief, *intents: Intent) -> dict[str, SceneObject]:
    return apply_ops(b.scene, [i.op for i in intents if i.op]).by_id()


def _rim(o: SceneObject, each: int = 400) -> np.ndarray[Any, Any]:
    """Points on the outline, worked out with a rotation matrix of its own."""
    a = math.radians(o.rotation[1])
    turn = np.array([[math.cos(a), math.sin(a)], [-math.sin(a), math.cos(a)]])
    w, d = o.size[0] / 2, o.size[1] / 2
    corners = np.array([[-w, -d], [w, -d], [w, d], [-w, d]]) @ turn.T + np.array([o.position[0], o.position[2]])
    t = np.linspace(0, 1, each, endpoint=False)[:, None]
    return np.concatenate([p + t * (q - p) for p, q in zip(corners, np.roll(corners, -1, axis=0), strict=True)])


def counted_gap(a: SceneObject, b: SceneObject) -> float:
    """The shortest way between two outlines by trying many points. It shares no code with `brief.geometry`."""
    one, two = _rim(a), _rim(b)
    return float(min(np.min(np.hypot(*(two - p).T)) for p in one))


def close(a: Sequence[float], b: Sequence[float], by: float = 1e-6) -> bool:
    return all(abs(p - q) <= by for p, q in zip(a, b, strict=True))
