"""The synthetic-only visitor feedback protocol, separate from designer consent."""

from collections.abc import Callable
from dataclasses import dataclass, field
from fractions import Fraction
from typing import Final, Literal

from ...canonical import MAX_SAFE_INTEGER, Json, digest_of, parse_json
from ...errors import need
from ..schema import ExposureBinding, Scale
from ..schema.wire import LOCALE, fields, token

SCHEMA: Final = "scenographist-model.affect-consent/v1"
PURPOSES: Final = ("evaluation", "research", "training")
MIN_COHORT: Final = 10
MAX_SESSION_MS: Final = 15 * 60 * 1000
type Purpose = Literal["evaluation", "research", "training"]


def read_choices(raw: bytes | str) -> frozenset[Purpose]:
    """All choices are explicit booleans. An opt-out has no derived identifier."""
    data = fields(parse_json(raw, 1024), "schema evaluation research training")
    need(data["schema"] == SCHEMA, "CONSENT_VERSION", "unknown consent version")
    evaluation, research, training = (data[key] for key in PURPOSES)
    need(all(type(value) is bool for value in (evaluation, research, training)), "CONSENT_CHOICES", "choices must be explicit booleans")
    need(evaluation or not (research or training), "CONSENT_CHOICES", "optional reuse requires voluntary feedback")
    selected: set[Purpose] = set()
    if evaluation:
        selected.add("evaluation")
    if research:
        selected.add("research")
    if training:
        selected.add("training")
    return frozenset(selected)


@dataclass(frozen=True, slots=True)
class Prompt:
    construct: str
    scale: Scale | None

    def to_json(self) -> dict[str, Json]:
        return {"construct": self.construct, "scale": self.scale.to_json() if self.scale is not None else None}


@dataclass(frozen=True, slots=True)
class FeedbackPacket:
    """Supplied by an adapter that verifies the frozen take and synthetic presentation."""

    id: str
    binding: ExposureBinding
    collect_until_ms: int
    retain_until_ms: int
    locale: str
    prompts: tuple[Prompt, ...]

    def __post_init__(self) -> None:
        token(self.id)
        token(self.locale, LOCALE)
        need(
            type(self.collect_until_ms) is type(self.retain_until_ms) is int and 0 < self.collect_until_ms < self.retain_until_ms <= MAX_SAFE_INTEGER,
            "CONSENT_PACKET",
            "collection and retention must have distinct deadlines",
        )
        need(
            1 <= len(self.prompts) <= 24 and len({prompt.construct for prompt in self.prompts}) == len(self.prompts),
            "CONSENT_PACKET",
            "the packet needs distinct preregistered prompts",
        )
        for prompt in self.prompts:
            token(prompt.construct)

    @property
    def project_id(self) -> str:
        return self.binding.context.project_id

    def digest(self) -> str:
        return digest_of({
            "schema": SCHEMA, "id": self.id, "synthetic": True, "exposureSha256": self.binding.context.digest(),
            "collectUntilMs": self.collect_until_ms, "retainUntilMs": self.retain_until_ms, "locale": self.locale,
            "prompts": [prompt.to_json() for prompt in self.prompts],
        })  # fmt: skip


type VerifyPacket = Callable[[FeedbackPacket], bool]
type AuthorizeUse = Callable[[str, Purpose], bool]


@dataclass(frozen=True, slots=True)
class Credentials:
    participant_id: str = field(repr=False)
    response_id: str = field(repr=False)
    secret: str = field(repr=False)
    submission_expires_ms: int


@dataclass(frozen=True, slots=True)
class Submission:
    response_id: str = field(repr=False)
    digest: str = field(repr=False)


@dataclass(frozen=True, slots=True)
class Report:
    artifact_id: str
    exposure_sha256: str
    synthetic_count: int
    human_count: int
    means: tuple[tuple[str, Fraction], ...]


@dataclass(frozen=True, slots=True)
class Deletion:
    artifact_id: str
    cause: Literal["withdrawal", "retention", "policy"]


@dataclass(frozen=True, slots=True)
class Audit:
    action: str
    count: int
