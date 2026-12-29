"""Carries a place from one frame to another, exactly or not at all, and says whether some claims make up a place in 1D to 5D."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from fractions import Fraction
from typing import Literal

from ...errors import need
from .model import Claim, Dimensions, Frame, Step
from .number import bounded, seconds, ticks

type Point = Mapping[str, Fraction]


def _up(p: Point, s: Step) -> dict[str, Fraction]:
    out = dict(s.origin)
    for own, (to, sign) in s.axes.items():
        out[to] = bounded(out[to] + bounded(sign * s.scale * p[own]))
    return out


def _down(p: Point, s: Step) -> dict[str, Fraction]:
    on = {to for to, _ in s.axes.values()}
    need(all(p[a] == at for a, at in s.origin.items() if a not in on), "OFF_THE_PLANE", "the place is not in this drawing")
    return {own: bounded(bounded(p[to] - s.origin[to]) * sign / s.scale) for own, (to, sign) in s.axes.items()}


def _above(d: Dimensions, frame: str) -> list[Frame]:
    need(frame in d.frames, "FRAME_UNKNOWN", "a frame that is not here")
    line = [d.frames[frame]]
    while (parent := line[-1].parent) is not None:
        line.append(d.frames[parent])
    return line


def _step(f: Frame) -> Step:
    need(f.status != "withheld", "FRAME_WITHHELD", f"where {f.id} lies may not be shown")
    need(f.step is not None, "SCALE_UNKNOWN", f"nobody has said how {f.id} lies in its parent")
    assert f.step is not None  # noqa: S101  for the type checker
    return f.step


def carry(d: Dimensions, p: Point, frame: str, to: str) -> dict[str, Fraction]:
    """The same place in another frame: up to the first frame that both lie in, and down from there."""
    a, b = _above(d, frame), _above(d, to)
    need(set(p) == set(a[0].axes), "AXIS_MISSING", "a place needs a value on every axis of its frame")
    shared = next((f.id for f in a if f.id in {g.id for g in b}), None)
    need(shared is not None, "FRAMES_APART", "the two frames lie in nothing in common")
    out = dict(p)
    for f in a:
        if f.id == shared:
            break
        out = _up(out, _step(f))
    for f in reversed(b[: [g.id for g in b].index(str(shared))]):
        out = _down(out, _step(f))
    return out


def mirrored(d: Dimensions, frame: str) -> bool | None:
    """Whether the frame shows its parent as in a mirror. None for a flat frame in space: that depends on the side one looks from."""
    f = d.frames[frame]
    step, above = _step(f), d.frames[str(f.parent)].axes
    if len(above) != len(f.axes):
        return None
    order = [above.index(step.axes[a][0]) for a in f.axes]
    swaps = sum(order[i] > order[j] for i in range(len(order)) for j in range(i + 1, len(order)))
    return (swaps + sum(sign < 0 for _, sign in step.axes.values())) % 2 == 1


def between_clocks(d: Dimensions, at: Fraction, clock: str, to: str) -> Fraction:
    """A moment of one clock on another. Only for clocks that start together, and only where it is a whole tick there."""
    need(clock in d.clocks and to in d.clocks, "CLOCK_UNKNOWN", "a clock that is not here")
    a, b = d.clocks[clock], d.clocks[to]
    need(a.event == b.event, "CLOCKS_APART", "nobody knows yet when the event happens")
    time = at if a.per_second is None else seconds(at, a.per_second)
    return time if b.per_second is None else ticks(time, b.per_second)


def distance(d: Dimensions, a: str, b: str) -> Fraction:
    """How far one claim's value is from another's on the same axis. Between two choices there is no such thing."""
    x, y = _claim(d, a), _claim(d, b)
    need((x.space, x.axis, x.frame) == (y.space, y.axis, y.frame), "AXES_APART", "two axes; carry both into one frame first")
    need(isinstance(x.value, Fraction) and isinstance(y.value, Fraction), "NO_DISTANCE", "choices, and values that are not known, have no distance")
    assert isinstance(x.value, Fraction) and isinstance(y.value, Fraction)  # noqa: S101  for the type checker
    return bounded(abs(x.value - y.value))


def _claim(d: Dimensions, key: str) -> Claim:
    need(key in d.claims, "CLAIM_UNKNOWN", "a claim that is not here")
    return d.claims[key]


@dataclass(frozen=True, slots=True)
class Place:
    layers: Literal[1, 2, 3, 4, 5]
    subject: str
    frame: str
    clock: str | None
    #: Scenario variable to the value it is held at.
    scenario: Mapping[str, Fraction | str | None]
    #: Claims without a usable value, each with its status. A place with any of them can't be computed with.
    open: Mapping[str, str]


def place(d: Dimensions, claims: Sequence[str]) -> Place:
    """The smallest layer that these claims make up. Refuses a set with a part missing, or with one that belongs to no layer.

    1: a station on a route, or a step of an order. 2: both axes of one flat frame. 3: x, y and z. 4: those and one time.
    5: those and at least one scenario variable.
    """
    got = [_claim(d, k) for k in claims]
    spaces = [c for c in got if c.space == "space"]
    times, scenario = [c for c in got if c.space == "time"], [c for c in got if c.space == "experience.variant"]
    need(len(set(claims)) == len(claims), "LAYER_REFUSED", "a claim is named twice")
    need(len(got) == len(spaces) + len(times) + len(scenario), "NOT_A_COORDINATE", "a size, an effect or an extra coordinate is no part of a place")
    need(spaces and len({(c.graph_ref, c.frame) for c in spaces}) == 1, "LAYER_REFUSED", "one thing in one frame")
    frame = d.frames[str(spaces[0].frame)]
    need(
        {c.axis for c in spaces} == set(frame.axes) and len(spaces) == len(frame.axes),
        "AXIS_MISSING",
        "a place needs a value on every axis of its frame",
    )
    flat = len(frame.axes)
    need(not (times or scenario) or flat == 3, "LAYER_REFUSED", "time comes on top of x, y and z")
    need(len(times) <= 1 and (times or not scenario), "LAYER_REFUSED", "one time, and a scenario only on top of it")
    need(len({c.frame for c in scenario}) == len(scenario), "LAYER_REFUSED", "one value for a scenario variable")
    layers = flat + bool(times) + bool(scenario)
    return Place(
        layers,  # type: ignore[arg-type]
        spaces[0].graph_ref,
        frame.id,
        times[0].frame if times else None,
        {str(c.frame): c.value for c in scenario},
        {c.id: c.status for c in got if c.status not in ("known", "assumed")},
    )
