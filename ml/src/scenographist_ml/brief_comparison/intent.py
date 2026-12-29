"""What comes in and what comes out. These records belong to this package and are no format of the product."""

from collections.abc import Mapping
from dataclasses import dataclass, field
from fractions import Fraction
from typing import Literal

from ..canonical import Json, digest_of
from ..data.scene import Op, Scene
from ..planner.baseline import Revision

SCHEMA = "sceno.model.brief/v1"
type Decision = Literal["PROCEED", "ASK", "REFUSE"]
type Action = Literal["move", "face", "keep-clear", "frame", "cue"]
#: Where a value was found: in the words, in the scene, a rule of this package, the person's own view, an answer, or the turn before.
type Origin = Literal["span", "scene", "default", "viewer", "answer", "previous"]
type Span = tuple[int, int]


@dataclass(frozen=True, slots=True)
class Viewer:
    """Where the person looks from: a camera of the scene, or a turn about Y in degrees. At 0 they look to -Z, as a camera does."""

    camera: str | None = None
    heading: float | None = None


@dataclass(frozen=True, slots=True)
class Cue:
    id: str
    name: str
    #: Its start, in ticks of the clock.
    tick: int
    muted: bool = False


@dataclass(frozen=True, slots=True)
class Clock:
    ticks_per_second: int
    duration: int


@dataclass(frozen=True, slots=True)
class Previous:
    """What the turn before was about, and in which revision."""

    target: str
    scene: Revision


@dataclass(frozen=True, slots=True)
class Brief:
    text: str
    locale: str
    #: The scene as it is now, frozen.
    scene: Scene
    #: The revision that the person was looking at while writing.
    asked_at: Revision
    #: Objects and cues that this person may change.
    allowed: frozenset[str]
    viewer: Viewer | None = None
    cues: tuple[Cue, ...] = ()
    clock: Clock | None = None
    previous: Previous | None = None
    aliases: Mapping[str, tuple[str, ...]] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class Field:
    value: str
    origin: Origin
    #: Places in the text, in characters. The text is in Unicode form NFC.
    spans: tuple[Span, ...] = ()

    def to_json(self) -> dict[str, Json]:
        return {"value": self.value, "from": self.origin, "spans": [list(s) for s in self.spans]}


@dataclass(frozen=True, slots=True)
class Amount:
    """An exact amount, with the words that said it. One that was worked out from the scene has no words."""

    value: Fraction
    unit: Literal["m", "s"]
    origin: Origin
    original: str | None = None
    original_unit: str | None = None
    span: Span | None = None

    def to_json(self) -> dict[str, Json]:
        return {
            "value": str(self.value), "unit": self.unit, "from": self.origin, "original": self.original, "originalUnit": self.original_unit,
            "span": None if self.span is None else list(self.span),
        }  # fmt: skip


@dataclass(frozen=True, slots=True)
class Intent:
    action: Action
    target: Field
    relation: Field
    reference: Field | None = None
    frame: Field | None = None
    direction: Field | None = None
    #: The direction in the world, as x, y, z.
    world: tuple[float, float, float] | None = None
    #: How far, how late, or how long after something.
    quantity: Amount | None = None
    #: The gap that is wanted afterwards.
    gap: Amount | None = None
    #: The time at which a cue then starts.
    tick: int | None = None
    #: The one operation of the product that does it. None for a rule and for a cue, for which the product has none.
    op: Op | None = None
    #: What has to be true afterwards. `check.failures` measures each one.
    post: tuple[Mapping[str, Json], ...] = ()

    def to_json(self) -> dict[str, Json]:
        def of(f: Field | Amount | None) -> Json:
            return None if f is None else f.to_json()

        return {
            "action": self.action, "target": of(self.target), "reference": of(self.reference), "relation": of(self.relation),
            "frame": of(self.frame),
            "direction": of(self.direction), "world": None if self.world is None else list(self.world),
            "quantity": of(self.quantity), "gap": of(self.gap),
            "tick": self.tick, "op": None if self.op is None else self.op.to_json(), "postconditions": list(self.post),
        }  # fmt: skip


@dataclass(frozen=True, slots=True)
class Option:
    value: str
    text: str

    def to_json(self) -> dict[str, Json]:
        return {"value": self.value, "text": self.text}


@dataclass(frozen=True, slots=True)
class Question:
    """One question whose answers lead to different edits. Without options, an amount is asked for."""

    code: str
    slot: str
    text: str
    options: tuple[Option, ...]
    #: The question is about this scene and these words only.
    scene: Revision
    brief_sha256: str
    #: What was answered before, slot to value.
    answered: tuple[tuple[str, str], ...] = ()

    def to_json(self) -> dict[str, Json]:
        return {
            "code": self.code, "slot": self.slot, "text": self.text, "options": [o.to_json() for o in self.options],
            "scene": {"id": self.scene.scene, "revision": self.scene.revision, "sha256": self.scene.sha256}, "briefSha256": self.brief_sha256,
            "answered": [list(a) for a in self.answered],
        }  # fmt: skip


@dataclass(frozen=True, slots=True)
class Grounded:
    decision: Decision
    scene: Revision
    code: str | None = None
    #: For people. It names what was not understood or not allowed.
    message: str | None = None
    #: Everything that was asked for, in order. Empty unless all of it can go ahead.
    intents: tuple[Intent, ...] = ()
    #: Every slot that is still open. The question is about one of them.
    missing: tuple[str, ...] = ()
    question: Question | None = None

    def to_json(self) -> dict[str, Json]:
        whole: dict[str, Json] = {
            "schema": SCHEMA, "decision": self.decision, "code": self.code, "message": self.message,
            "scene": {"id": self.scene.scene, "revision": self.scene.revision, "sha256": self.scene.sha256},
            "intents": [i.to_json() for i in self.intents], "missing": list(self.missing),
            "question": None if self.question is None else self.question.to_json(),
        }  # fmt: skip
        return {**whole, "sha256": digest_of(whole)}


def revision(scene: Scene) -> Revision:
    return Revision(scene.id, scene.revision, scene.digest())


def brief_digest(b: Brief) -> str:
    """The words and everything besides the scene that changes what they mean."""
    v = b.viewer
    return digest_of({
        "text": b.text, "locale": b.locale, "aliases": {k: list(a) for k, a in b.aliases.items()}, "allowed": sorted(b.allowed),
        "viewer": None if v is None else {"camera": v.camera, "heading": v.heading},
        "cues": [[c.id, c.name, c.tick, c.muted] for c in b.cues],
        "clock": None if b.clock is None else [b.clock.ticks_per_second, b.clock.duration],
        "previous": None if b.previous is None else [b.previous.target, b.previous.scene.sha256],
    })  # fmt: skip
