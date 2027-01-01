"""Stable v1 interfaces for the affect workstreams."""

from .exposure import ExposureBinding, ExposureContext, InstrumentRef, bind_exposure, read_exposure
from .records import (
    AffectHypothesis,
    AffectObservation,
    AffectRecord,
    AffectTarget,
    AggregateEstimate,
    Alternative,
    AuthorizeEvidence,
    EvidenceRef,
    ExperienceRating,
    Interval,
    Locale,
    Reading,
    Scale,
    read_evidence_ref,
    read_record,
)

__all__ = [
    "AffectHypothesis",
    "AffectObservation",
    "AffectRecord",
    "AffectTarget",
    "AggregateEstimate",
    "Alternative",
    "AuthorizeEvidence",
    "EvidenceRef",
    "ExperienceRating",
    "ExposureBinding",
    "ExposureContext",
    "InstrumentRef",
    "Interval",
    "Locale",
    "Reading",
    "Scale",
    "bind_exposure",
    "read_evidence_ref",
    "read_exposure",
    "read_record",
]
