"""What somebody means by "5D", "4D" or "compare quiet and standard at 12 s". Either one meaning, or a question with choices.

A few closed sentences in English and French. It never picks a meaning: "5D" alone is always a question. Whatever it does not know
is `not-understood`, and the reader of briefs (`docs/ml/brief.md`) can still try.
"""

import re
from collections.abc import Collection, Mapping
from dataclasses import dataclass
from fractions import Fraction
from typing import Literal

from ...brief.quantity import read as amount
from ...brief.words import Locale, fold
from ...errors import need
from .model import Dimensions, Variant

MAX_TEXT = 500


@dataclass(frozen=True, slots=True)
class Option:
    id: str
    text: str


@dataclass(frozen=True, slots=True)
class Clarify:
    """One question. `reason` is stable, the text is for people."""

    reason: str
    question: str
    options: tuple[Option, ...]
    kind: Literal["clarify"] = "clarify"


@dataclass(frozen=True, slots=True)
class Compare:
    """The same moment under several values of one scenario variable. Everything else stays as it is."""

    variant: str
    choices: tuple[str, ...]
    #: Seconds of the score.
    at: Fraction
    kind: Literal["compare"] = "compare"


@dataclass(frozen=True, slots=True)
class Elsewhere:
    """Understood, and not a coordinate. `permitted` says whether the reader may ask the system that owns it. No figure is ever given here."""

    namespace: str
    permitted: bool
    text: str
    kind: Literal["elsewhere"] = "elsewhere"


@dataclass(frozen=True, slots=True)
class Unread:
    kind: Literal["not-understood"] = "not-understood"


type Answer = Clarify | Compare | Elsewhere | Unread

_NOT = re.compile(r"\b(?:not|don't|never|no|without|ne|n'|pas|jamais|sans|aucune?)\b|\bn'")
_LAYER = re.compile(r"\b(?P<n>\d+)\s?-?d\b|\b(?P<m>\d+|one|two|three|four|five|une?|deux|trois|quatre|cinq)[ -]dimension(?:s|al|nel|nelle)?\b")
_WORDS = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "un": 1, "une": 1, "deux": 2, "trois": 3, "quatre": 4, "cinq": 5}
_COST = re.compile(r"\b(?:costs?|costing|price[sd]?|pricing|budgets?|quotes?|estimates?|couts?|prix|devis|chiffrage|tarifs?)\b")
_WORK = re.compile(r"\b(?:construction|building work|build schedule|gantt|bim|chantier|planning de (?:montage|travaux))\b")
_SENSES = re.compile(r"\b(?:scents?|smells?|wind|vibrations?|motion seats?|effects?|haze|odeurs?|parfums?|vent|effets?|brume)\b")
_COMPARE = {
    "en": re.compile(r"(?:please )?compare (?:the )?(?P<list>.+?)(?: (?:modes?|versions?|variants?|visits?))?(?: at (?P<at>.+?))?[.!?]?"),
    "fr": re.compile(r"(?:compare[rz]?) (?:les? |la |l')?(?P<list>.+?)(?: a (?P<at>.+?))?[.!?]?"),
}
_AND = {
    "en": r"\s*,\s*(?:and |with )?|\s+(?:and|with|to|versus|vs\.?|against) (?:the )?",
    "fr": r"\s*,\s*(?:et )?|\s+(?:et|avec|contre) (?:les? |la |l')?",
}

_ASKED: Mapping[Locale, Mapping[int, tuple[str, str, tuple[tuple[str, str], ...]]]] = {
    "en": {
        1: ("which-line", "One dimension of what?", (("route", "the distance along a route"), ("order", "the order of the stops"))),
        2: ("which-flat-view", "Which flat view?", (("plan", "a plan"), ("section", "a section"), ("image", "an image from a camera"))),
        3: ("which-space", "Which three dimensions?", (("world", "the scene in metres"), ("object", "one object by itself"))),
        4: ("which-time", "Change over which time?", (
            ("clock", "the time of the score"),
            ("event", "the time since something happens"), ("bim.schedule", "a building schedule, kept elsewhere"))),
        5: ("which-fifth", "What should the fifth dimension be?", (
            ("experience.variant", "another version of the visit ({examples})"),
            ("effects.sensory", "effects that people feel, such as wind or scent"),
            ("bim.cost", "cost, which is a separate estimate"), ("math.coordinate", "an extra coordinate of a mathematical shape"))),
    },
    "fr": {
        1: ("which-line", "Une dimension de quoi ?", (("route", "la distance le long d'un parcours"), ("order", "l'ordre des arrêts"))),
        2: ("which-flat-view", "Quelle vue plane ?", (("plan", "un plan"), ("section", "une coupe"), ("image", "l'image d'une caméra"))),
        3: ("which-space", "Quelles trois dimensions ?", (("world", "la scène en mètres"), ("object", "un objet seul"))),
        4: ("which-time", "Un changement selon quel temps ?", (
            ("clock", "le temps de la partition"),
            ("event", "le temps depuis un événement"), ("bim.schedule", "un planning de travaux, tenu ailleurs"))),
        5: ("which-fifth", "Que doit être la cinquième dimension ?", (
            ("experience.variant", "une autre version de la visite ({examples})"),
            ("effects.sensory", "des effets que l'on ressent, comme le vent ou une odeur"),
            ("bim.cost", "le coût, qui est une estimation à part"), ("math.coordinate", "une coordonnée de plus d'une forme mathématique"))),
    },
}  # fmt: skip
_SAY: Mapping[Locale, Mapping[str, str]] = {
    "en": {
        "no-variant": "none is set up yet",
        "bim.cost": "Cost is a separate estimate. It is no part of the scene's coordinates, and there is no figure for it here.",
        "bim.schedule": "A building schedule is a separate plan of work. It is no part of the score's time.",
        "effects.sensory": "Effects that people feel are recorded under their own name. They are not a coordinate, and nothing here can run one.",
        "when": "At which moment, in minutes and seconds of the score?", "which-variable": "Which one do you mean?",
        "two-times": "Is that the time of the score? Say it with a unit, such as 12 s.",
    },
    "fr": {
        "no-variant": "aucune n'est encore définie",
        "bim.cost": "Le coût est une estimation à part. Il ne fait pas partie des coordonnées de la scène, "
        "et aucun chiffre n'est donné ici.",
        "bim.schedule": "Un planning de travaux est un document à part. Il ne fait pas partie du temps de la partition.",
        "effects.sensory": "Les effets ressentis sont notés sous leur propre nom. Ce n'est pas une coordonnée, et rien ici ne peut en déclencher un.",
        "when": "À quel moment, en minutes et secondes de la partition ?", "which-variable": "Lequel voulez-vous dire ?",
        "two-times": "Est-ce le temps de la partition ? Donnez-le avec une unité, par exemple 12 s.",
    },
}  # fmt: skip


def _known(d: Dimensions) -> list[Variant]:
    return [d.variants[k] for k in sorted(d.variants) if d.variants[k].status == "known" and d.variants[k].choices]


def _compare(text: str, locale: Locale, d: Dimensions) -> Answer | None:
    found = _COMPARE[locale].fullmatch(text)
    if not found:
        return None
    said = [x for x in re.split(_AND[locale], found["list"]) if x]
    fits = [
        (v, picked) for v in _known(d) if len(picked := [c for w in said for c in v.choices if fold(c) == w]) == len(said) == len(set(picked)) >= 2
    ]
    if not fits:
        return None
    if len(fits) > 1:
        return Clarify("which-variable", _SAY[locale]["which-variable"], tuple(Option(v.id, v.name) for v, _ in fits))
    if found["at"] is None:
        return Clarify("when", _SAY[locale]["when"], ())
    at = amount(found["at"], 0, locale)
    if at is None or at.end != len(found["at"]) or at.problem or at.kind != "time" or at.value < 0:
        return Clarify("when", _SAY[locale]["two-times"], ())
    return Compare(fits[0][0].id, tuple(fits[0][1]), at.value)


def understand(text: str, locale: Locale, d: Dimensions, may_estimate: Collection[str] = ()) -> Answer:
    """`may_estimate` holds the namespaces that this reader has a permission for elsewhere, such as `bim.cost`."""
    need(isinstance(text, str) and len(text) <= MAX_TEXT, "TEXT_REFUSED", f"at most {MAX_TEXT} characters")
    need(locale in _ASKED, "LOCALE_UNKNOWN", "English or French")
    plain = " ".join(fold(text).split())
    if _NOT.search(plain):
        return Unread()
    if (compared := _compare(plain, locale, d)) is not None:
        return compared
    layers = {_WORDS.get(m["n"] or m["m"]) or int(m["n"] or m["m"]) for m in _LAYER.finditer(plain)}
    if len(layers) != 1 or (n := layers.pop()) not in _ASKED[locale]:
        return Unread()
    for space, pattern in (("bim.cost", _COST), ("bim.schedule", _WORK), ("effects.sensory", _SENSES)):
        if pattern.search(plain):
            return Elsewhere(space, space in may_estimate, _SAY[locale][space])
    reason, question, options = _ASKED[locale][n]
    examples = " / ".join(c for v in _known(d)[:1] for c in v.choices[:3]) or _SAY[locale]["no-variant"]
    return Clarify(reason, question, tuple(Option(i, t.format(examples=examples)) for i, t in options))
