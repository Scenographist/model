"""Affect design and commercial claims gates for trusted Product adapters."""

from .claims import ClaimDecision, ClaimScope, Release, VerifiedFact, check_claim, validate_commercial_text
from .design import DesignDecision, check_design, policy_digest

__all__ = [
    "ClaimDecision",
    "ClaimScope",
    "DesignDecision",
    "Release",
    "VerifiedFact",
    "check_claim",
    "check_design",
    "policy_digest",
    "validate_commercial_text",
]
