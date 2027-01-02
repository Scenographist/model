"""Small authored-intent contract. Free-form directions never reach an edit or a model."""

import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Protocol

from ...canonical import Json, digest_of, parse_json
from ...errors import need
from ..journey.contract import ALTERNATIVES
from ..schema.wire import LOCALE, choice, fields, integer, items, token

BRIEF = "scenographist-model.affect-concept-brief/v1"
INTENTIONS = ("calm", "wonder", "awe", "playfulness", "tension", "curiosity")
CHANNELS = ("architecture", "geometry", "material", "light", "color", "sound", "narrative", "movement", "interaction")
REGIONS = ("station", "route", "journey")
PREFERENCES = (*ALTERNATIVES, "no-strobing")
LOCALES = ("en", "en-GB", "en-US", "fr", "fr-FR")
QUESTIONS = {
    "intention": "Which of calm, wonder, awe, playfulness, tension or curiosity should this design explore?",
    "locale": "Which supported brief locale should I use?",
    "scale": "Should the concept focus on a station, the route or the whole journey?",
    "context": "What reviewed audience and presentation context should qualify any research comparison?",
    "alternatives": "Which additional approved edit or presentation option can I compare with the current design?",
    "access": "Which authorized route or presentation carries the requested accessibility options?",
    "constraint": "Which unresolved engineering constraint applies to this edit?",
}


@dataclass(frozen=True, slots=True)
class Intention:
    id: str
    priority: int


@dataclass(frozen=True, slots=True)
class Brief:
    intentions: tuple[Intention, ...]
    locale: str | None
    scale: str | None
    context: str | None
    channels: tuple[str, ...]
    preferences: tuple[str, ...]
    fixture: bool

    def missing(self) -> tuple[str, ...]:
        return tuple(
            name
            for name, value in (("intention", self.intentions), ("locale", self.locale), ("scale", self.scale), ("context", self.context))
            if not value
        )

    def to_json(self) -> dict[str, Json]:
        return {
            "schema": BRIEF, "purpose": "concept-design", "intentions": [{"id": i.id, "priority": i.priority} for i in self.intentions],
            "locale": self.locale, "scale": self.scale, "context": self.context, "channels": self.channels,
            "preferences": self.preferences, "fixture": self.fixture,
        }  # fmt: skip

    def digest(self) -> str:
        return digest_of(self.to_json())


def read_brief(raw: bytes | str) -> Brief:
    v = fields(parse_json(raw, 16 * 1024), "schema purpose intentions locale scale context channels preferences fixture")
    need(v["schema"] == BRIEF and type(v["fixture"]) is bool, "CONCEPT_SHAPE", "the concept brief version or evidence class is invalid")
    need(v["purpose"] == "concept-design", "CONCEPT_POLICY", "only authored concept design is served")
    goals = []
    for item in items(v["intentions"], 0, len(INTENTIONS)):
        row = fields(item, "id priority")
        importance = integer(row["priority"], 1)
        need(importance <= 5, "CONCEPT_BUDGET", "priorities are from one to five")
        need(isinstance(row["id"], str) and row["id"] in INTENTIONS, "CONCEPT_INTENTION", "choose a recognized authored intention")
        goals.append(Intention(row["id"], importance))
    channels = tuple(choice(item, CHANNELS) for item in items(v["channels"], 0, len(CHANNELS)))
    prefs = tuple(choice(item, PREFERENCES) for item in items(v["preferences"], 0, len(PREFERENCES)))
    need(
        len(goals) == len({goal.id for goal in goals}) and len(channels) == len(set(channels)) and len(prefs) == len(set(prefs)),
        "CONCEPT_SHAPE",
        "the author declared a term twice",
    )
    locale = None if v["locale"] is None else token(v["locale"], LOCALE)
    need(locale is None or locale in LOCALES, "CONCEPT_LOCALE", "choose a supported locale")
    need(v["scale"] is None or v["scale"] in REGIONS, "CONCEPT_SCALE", "select a station, route or journey")
    scale = v["scale"]
    return Brief(
        tuple(goals),
        locale,
        scale,
        None if v["context"] is None else token(v["context"]),
        channels or CHANNELS,
        prefs,
        v["fixture"],
    )


class AuthoredClause(Protocol):
    @property
    def field(self) -> str: ...
    @property
    def state(self) -> str: ...
    @property
    def text(self) -> str: ...


class AuthoredDraft(Protocol):
    @property
    def locale(self) -> str: ...
    @property
    def clauses(self) -> Sequence[AuthoredClause]: ...
    def digest(self) -> str: ...


_TRANSLATED = {
    "calme": "calm",
    "émerveillement": "wonder",
    "sublime": "awe",
    "ludique": "playfulness",
    "tension": "tension",
    "curiosité": "curiosity",
}


def from_creative_draft(draft: AuthoredDraft, brief: Brief, *, authorize_draft: Callable[[str], bool]) -> Brief:
    """Resolve the incumbent creative draft's exact authored affect terms only."""
    identity = draft.digest()
    need(authorize_draft(identity) is True, "CONCEPT_AUTHORITY", "the authored creative draft has not been approved for this concept")
    clauses = [c for c in draft.clauses if c.field == "affect"]
    words = re.split(r"\s*[,/+;]\s*", clauses[0].text.casefold()) if len(clauses) == 1 and clauses[0].state == "supplied" else []
    values = tuple(_TRANSLATED.get(word, word) for word in words) if draft.locale.startswith("fr") else tuple(words)
    goals = tuple(Intention(word, 1) for word in values) if values and set(values) <= set(INTENTIONS) and len(values) == len(set(values)) else ()
    need(not brief.intentions or brief.intentions == goals, "CONCEPT_POLICY", "the current brief differs from the authorized affect clause")
    need(draft.digest() == identity and authorize_draft(identity) is True, "CONCEPT_AUTHORITY", "the approved draft changed")
    return Brief(
        goals, draft.locale if draft.locale in LOCALES else None, brief.scale, brief.context, brief.channels, brief.preferences, brief.fixture
    )
