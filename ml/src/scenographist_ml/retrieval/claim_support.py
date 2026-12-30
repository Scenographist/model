"""Check typed requirements against an authorized retrieval shortlist.

Search chooses the shortlist. A caller supplies typed requirements and facts that
were checked at their origin, independently of similar wording or a rank score.
"""

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Final

MAX_CLAIMS: Final = 32
MAX_WITNESSES: Final = 50
MAX_ALTERNATIVES: Final = 8
MAX_FACTS: Final = 8


@dataclass(frozen=True, slots=True)
class Scope:
    project: str
    purpose: str
    revision: str
    epoch: int


@dataclass(frozen=True, slots=True)
class Fact:
    entity: str
    property: str
    value: str


@dataclass(frozen=True, slots=True)
class Source:
    id: str
    sha256: str
    scope: Scope


@dataclass(frozen=True, slots=True)
class Witness:
    source: Source
    facts: tuple[Fact, ...]


@dataclass(frozen=True, slots=True)
class Claim:
    id: str
    alternatives: tuple[tuple[Fact, ...], ...]


@dataclass(frozen=True, slots=True)
class Support:
    claim: str
    citations: tuple[Source, ...]


def verify(claims: Sequence[Claim], witnesses: Sequence[Witness], scope: Scope, allowed: Callable[[Source], bool]) -> tuple[Support, ...]:
    """Return supported claims and their minimal witness paths. An empty result contains no hidden counts."""
    if len(claims) > MAX_CLAIMS or len(witnesses) > MAX_WITNESSES or len({c.id for c in claims}) != len(claims):
        return ()
    if any(not c.alternatives or len(c.alternatives) > MAX_ALTERNATIVES or any(not 1 <= len(p) <= MAX_FACTS for p in c.alternatives) for c in claims):
        return ()

    def live(source: Source) -> bool:
        try:
            return allowed(source) is True
        except Exception:
            return False

    needed = {(f.entity, f.property) for c in claims for path in c.alternatives for f in path}
    seen: set[str] = set()
    facts: dict[Fact, Source] = {}
    values: dict[tuple[str, str], set[str]] = {}
    contributing: list[Source] = []
    for witness in witnesses:
        source = witness.source
        if source.scope != scope or not live(source):
            continue
        if source.id in seen or len(witness.facts) > MAX_FACTS:
            return ()
        seen.add(source.id)
        relevant = [f for f in witness.facts if (f.entity, f.property) in needed]
        if relevant:
            contributing.append(source)
        for fact in relevant:
            facts.setdefault(fact, source)
            values.setdefault((fact.entity, fact.property), set()).add(fact.value)

    result: list[Support] = []
    for claim in claims:
        for path in claim.alternatives:
            if all(f in facts and len(values[(f.entity, f.property)]) == 1 for f in path):
                result.append(Support(claim.id, tuple(dict.fromkeys(facts[f] for f in path))))
                break
    return tuple(result) if all(live(source) for source in contributing) else ()
