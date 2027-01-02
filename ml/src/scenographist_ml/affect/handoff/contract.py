"""Private, read-only review authority and versioned Studio selection."""

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Final

from ...canonical import Json, digest_of, parse_json
from ...errors import need
from ..journey.contract import ALTERNATIVES, Revision
from ..schema.wire import HEX, LOCALE, choice, fields, integer, items, token

REQUEST: Final = "scenographist-model.affect-review-request/v1"
PACKET: Final = "scenographist-model.affect-review/v1"
COMPARISON: Final = "scenographist-model.affect-review-comparison/v1"
VIEWS = ("route", "plan", "world", "timeline", "scenario")
PANEL_STATES = ("off", "eligible", "opted-in", "opted-out", "withdrawn", "expired")
MAX_PACKET = 512 * 1024
MAX_SLOTS = 12


@dataclass(frozen=True, slots=True)
class Viewer:
    workspace: str
    principal: str = field(repr=False)
    project: str


@dataclass(frozen=True, slots=True)
class RouteChoice:
    path: str
    scenario: str

    def wire(self) -> dict[str, Json]:
        return {"pathId": self.path, "scenarioId": self.scenario}


@dataclass(frozen=True, slots=True)
class Focus:
    view: str
    beat: str


@dataclass(frozen=True, slots=True)
class Request:
    revision: Revision
    generation: int
    preferred: RouteChoice
    fallback: RouteChoice | None
    wall_tick: int
    focus: Focus | None
    access: tuple[str, ...]
    locale: str
    occasion: str
    sha: str


@dataclass(frozen=True, slots=True)
class Live:
    """Product's verification of one current view or one explicitly opened historical take."""

    workspace: str
    revision: Revision
    generation: int
    epoch: int
    visibility: str
    immersive: bool
    synthetic: bool
    panel: str
    panel_sha: str = field(repr=False)


type Verify = Callable[[Viewer, Revision, int], Live | None]
type Authorize = Callable[[Viewer, Live, str, str], bool]


@dataclass(frozen=True, slots=True)
class Authority:
    verify: Verify
    permit: Authorize


def _route(value: object) -> RouteChoice:
    v = fields(value, "pathId scenarioId")
    return RouteChoice(token(v["pathId"]), token(v["scenarioId"]))


def _revision(value: object) -> Revision:
    v = fields(value, "projectId sceneId revision takeId takeSha256 graphSha256 dimensionsSha256 policySha256")
    return Revision(
        token(v["projectId"]), token(v["sceneId"]), integer(v["revision"]), token(v["takeId"]), token(v["takeSha256"], HEX),
        token(v["graphSha256"], HEX), token(v["dimensionsSha256"], HEX), token(v["policySha256"], HEX),
    )  # fmt: skip


def read_request(raw: bytes | str) -> Request:
    body = parse_json(raw, 16 * 1024)
    v = fields(body, "schema revision generation primary fallback wallTick focus access locale occasion")
    need(v["schema"] == REQUEST, "HANDOFF_SHAPE", "unexpected Studio request schema")
    access = tuple(choice(item, ALTERNATIVES) for item in items(v["access"], 0, len(ALTERNATIVES)))
    need(len(set(access)) == len(access), "HANDOFF_SHAPE", "repeated access preference")
    focus = None
    if v["focus"] is not None:
        w = fields(v["focus"], "view beatId")
        focus = Focus(choice(w["view"], VIEWS), token(w["beatId"]))
    return Request(
        _revision(v["revision"]), integer(v["generation"]), _route(v["primary"]), None if v["fallback"] is None else _route(v["fallback"]),
        integer(v["wallTick"]), focus, access, token(v["locale"], LOCALE), token(v["occasion"]), digest_of(body),
    )  # fmt: skip
