"""Whether an adaptation study may start. Three questions, and today the answer to each is no."""

from collections.abc import Mapping
from typing import Any

from ..canonical import Json
from ..errors import Refusal
from ..ranker.grant import Request, Verifier, no_authority, permitted

#: The product's `coverageGain`: a smaller gap is not worth an adapter that somebody has to keep.
MINIMUM_GAP = 0.05


def may_start(report: Mapping[str, Any], scorer: str, request: Request, verifier: Verifier = no_authority) -> dict[str, Json]:
    """`report` compares `scorer`, here the baseline, with the best possible order on unseen families."""
    against: list[Json] = []
    own = report["scorers"][scorer]
    if report["evidence"] != "measured-with-people":
        against.append("there are no preferences of people to measure a gap with")
    if own["ndcg"] is None or 1 - own["ndcg"] < MINIMUM_GAP:
        against.append(f"{scorer} leaves less than {MINIMUM_GAP} to gain")
    try:
        permitted(request, verifier)
    except Refusal as refusal:
        against.append(refusal.message)
    return {"mayStart": not against, "against": against}
