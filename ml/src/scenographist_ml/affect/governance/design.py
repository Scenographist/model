"""Fail-closed review of offline, voluntarily accessible affect designs."""

from dataclasses import dataclass
from importlib.resources import files
from typing import Any

from ...canonical import digest_of, parse_json
from ...errors import need
from ..schema.wire import choice, fields, items

POLICY_SCHEMA = "scenographist-model.affect-claims-policy/v1"
DESIGN_SCHEMA = "scenographist-model.affect-design/v1"
CLAIM_SCHEMA = "scenographist-model.affect-claim/v1"
_POLICY: dict[str, Any] = parse_json(files(__package__).joinpath("policy.v1.json").read_bytes())


def policy_digest() -> str:
    return digest_of(_POLICY)


@dataclass(frozen=True, slots=True)
class DesignDecision:
    intentions: tuple[str, ...]
    required_accessibility: tuple[str, ...]
    policy_sha256: str


def check_design(raw: bytes | str) -> DesignDecision:
    """Check explicit behaviors and presented alternatives. No recruitment or live capture is served."""
    value = fields(
        parse_json(raw, 16 * 1024), "schema mode modality intentions activities feedbackOptIn feedbackRequired accessConditions sensory alternatives"
    )
    need(value["schema"] == DESIGN_SCHEMA, "GOV_VERSION", "unknown affect design version")
    need(value["mode"] in ("offline-fixture", "design-review"), "GOV_LIVE", "live activity requires a separate study and privacy decision")
    modality = choice(value["modality"], ("physical", "render", "desktop", "VR", "AR"))
    intentions = tuple(choice(item, _POLICY["intentions"]) for item in items(value["intentions"], 1, 12))
    need(len(set(intentions)) == len(intentions), "GOV_DESIGN", "duplicate authored intention")
    activities = items(value["activities"], 0, 12)
    need(all(isinstance(item, str) and item in _POLICY["activities"] for item in activities), "GOV_ACTIVITY", "unsupported capture, targeting or use")
    need(len(set(activities)) == len(activities), "GOV_DESIGN", "duplicate activity")
    need(
        type(value["feedbackOptIn"]) is bool and ("structured-feedback" not in activities or value["feedbackOptIn"]),
        "GOV_VOLUNTARY",
        "feedback collection needs an affirmative choice",
    )
    gates = fields(value["accessConditions"], "gallery pricing navigation")
    need(value["feedbackRequired"] is False and all(item is False for item in gates.values()), "GOV_VOLUNTARY", "feedback must never gate access")

    sensory = fields(value["sensory"], "audio motion intense")
    alternatives = fields(value["alternatives"], "captions reducedIntensity quietPath pause leave nonHeadset previewLimits")
    need(all(type(item) is bool for item in (*sensory.values(), *alternatives.values())), "GOV_DESIGN", "accessibility declarations must be explicit")
    required: set[str] = set(_POLICY["alwaysRequiredAccessibility"])
    for key, enabled in (*sensory.items(), ("immersive", modality in ("VR", "AR"))):
        if enabled:
            required.update(_POLICY["accessibilityByCondition"][key])
    need(all(alternatives[key] is True for key in required), "GOV_ACCESSIBILITY", "the presentation lacks a required alternative")
    return DesignDecision(intentions, tuple(sorted(required)), policy_digest())
