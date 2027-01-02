"""Deterministic, authored experience hypotheses and reversible design previews."""

from .assistant import ROLE, Evidence, generate
from .brief import Brief, from_creative_draft, read_brief
from .evidence import Query
from .preview import Context, Editorial, Presentation, Selection, Spatial, replay_phase
from .qualification import portfolio_extension, qualify

__all__ = [
    "ROLE",
    "Brief",
    "Context",
    "Editorial",
    "Evidence",
    "Presentation",
    "Query",
    "Selection",
    "Spatial",
    "from_creative_draft",
    "generate",
    "portfolio_extension",
    "qualify",
    "read_brief",
    "replay_phase",
]
