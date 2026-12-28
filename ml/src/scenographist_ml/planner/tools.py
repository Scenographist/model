"""Four read-only questions about a frozen scene, with the answers of `src/service/scene-tools.ts`.

No model decides these answers and nothing here can change a scene. Both
languages run the cases in `contracts/model-service/cases.v1.json`.
"""

import math
import time
from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal

from ..canonical import Json, canonical, parse_json, sha256_hex
from ..errors import Refusal, need

type ToolName = Literal["scene.summary", "scene.find", "scene.object", "scene.distance"]
#: Tool name to its arguments: whether each is needed, and its greatest length.
TOOLS: Mapping[str, Mapping[str, tuple[bool, int]]] = {
    "scene.summary": {},
    "scene.find": {"text": (False, 100), "kind": (False, 64)},
    "scene.object": {"id": (True, 100)},
    "scene.distance": {"a": (True, 100), "b": (True, 100)},
}
MAX_MATCHES = 20
MAX_INPUT_TEXT = 2000


@dataclass(frozen=True, slots=True)
class FrozenScene:
    bounds: Mapping[str, Json]
    objects: tuple[Mapping[str, Any], ...]

    def ids(self) -> list[str]:
        return [o["id"] for o in self.objects]


def _is_vec(v: object) -> bool:
    return isinstance(v, Mapping) and all(isinstance(v.get(k), int | float) and not isinstance(v[k], bool) for k in "xyz")


def read_frozen(text: str | bytes) -> FrozenScene:
    """What the tools need. Other fields may be there; they are never returned."""
    try:
        value = parse_json(text)
    except Refusal as refusal:
        raise Refusal("SCENE_UNREADABLE", "the scene is not strict JSON") from refusal
    ok = isinstance(value, Mapping) and isinstance(value.get("bounds"), Mapping) and isinstance(value.get("objects"), list)
    need(ok, "SCENE_UNREADABLE", "a scene needs bounds and objects")
    for o in value["objects"]:
        fine = isinstance(o, Mapping) and all(isinstance(o.get(k), str) for k in ("id", "name", "kind"))
        need(
            fine and _is_vec(o.get("position")) and _is_vec(o.get("rotation")) and isinstance(o.get("size"), Mapping),
            "SCENE_UNREADABLE",
            "an object has no usable identity or placement",
        )
    scene = FrozenScene(value["bounds"], tuple(value["objects"]))
    need(len(set(scene.ids())) == len(scene.objects), "SCENE_UNREADABLE", "two objects share an id")
    return scene


def call_tool(scene: FrozenScene, tool: str, given: object) -> str:
    """The answer as canonical JSON, so that equal answers have equal digests."""
    allowed = TOOLS.get(tool)
    if allowed is None:
        raise Refusal("TOOL_REFUSED", f"{tool[:64]!r} is not a tool")
    known = isinstance(given, Mapping) and set(given) <= set(allowed) and all(k in given or not needed for k, (needed, _) in allowed.items())
    if not isinstance(given, Mapping) or not known or not all(isinstance(v, str) and 1 <= len(v) <= allowed[k][1] for k, v in given.items()):
        raise Refusal("INVALID_TOOL_ARGUMENTS", f"{tool} was called with other arguments")
    by = {o["id"]: o for o in scene.objects}
    if tool == "scene.summary":
        return canonical({"bounds": scene.bounds, "kinds": dict(Counter(o["kind"] for o in scene.objects)), "objects": len(scene.objects)})
    if tool == "scene.find":
        text, kind = given.get("text", "").lower(), given.get("kind")
        found = [o for o in scene.objects if text in o["name"].lower() and kind in (None, o["kind"])]
        return canonical({"matches": [{k: o[k] for k in ("id", "name", "kind")} for o in found[:MAX_MATCHES]], "total": len(found)})
    if tool == "scene.object":
        one = by.get(given["id"])
        if one is None:
            return canonical({"found": False})
        shown = {k: one[k] for k in ("id", "name", "kind", "position", "size", "rotation")}
        return canonical({"found": True, "object": {**shown, "locked": one.get("locked") is True}})
    a, b = by.get(given["a"]), by.get(given["b"])
    if a is None or b is None:
        return canonical({"found": False})
    metres = math.dist([a["position"][k] for k in "xyz"], [b["position"][k] for k in "xyz"])
    return canonical({"found": True, "metres": math.floor(metres * 1e6 + 0.5) / 1e6})


@dataclass(frozen=True, slots=True)
class Budget:
    max_turns: int = 8
    max_tool_calls: int = 6
    max_output_tokens: int = 1024
    max_seconds: float = 20.0

    def __post_init__(self) -> None:
        ok = 1 <= self.max_turns <= 32 and 0 <= self.max_tool_calls <= 16 and 1 <= self.max_output_tokens <= 8192 and 0 < self.max_seconds <= 120
        need(ok, "BUDGET_REFUSED", "a budget is outside its limits")


@dataclass(slots=True)
class ToolSession:
    """Calls tools within a budget and keeps what was asked, in the shape of the model service's evidence."""

    scene: FrozenScene
    budget: Budget
    allowed: Sequence[str] = tuple(TOOLS)
    cancelled: Callable[[], bool] = lambda: False
    clock: Callable[[], float] = time.monotonic
    evidence: list[dict[str, Json]] = field(default_factory=list)
    _start: float = field(init=False)

    def __post_init__(self) -> None:
        self._start = self.clock()

    def check(self) -> None:
        need(not self.cancelled(), "CANCELLED", "the caller stopped the request")
        need(self.clock() - self._start < self.budget.max_seconds, "BUDGET_EXCEEDED", "out of time")

    def call(self, tool: str, given: object) -> str:
        self.check()
        need(len(self.evidence) < self.budget.max_tool_calls, "BUDGET_EXCEEDED", "too many tool calls")
        need(tool in self.allowed, "TOOL_REFUSED", "this request may not use that tool")
        answer = call_tool(self.scene, tool, given)
        text = canonical(given)  # type: ignore[arg-type]
        need(len(text) <= MAX_INPUT_TEXT, "INVALID_TOOL_ARGUMENTS", "too long")
        self.evidence.append({"tool": tool, "inputText": text, "resultSha256": sha256_hex(answer)})
        return answer
