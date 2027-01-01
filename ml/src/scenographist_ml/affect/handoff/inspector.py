"""Accessible equivalent of the linked Studio dimensions for the bound review."""

from typing import Any

from ...canonical import Json, digest_of
from ...errors import Refusal, need
from .contract import VIEWS
from .review import Packet


def inspect(packet: Packet) -> dict[str, Json]:
    review: dict[str, Any] = packet.read()
    rows: list[Json] = []
    for beat in review["beats"]:
        location = beat["location"]
        interval = location["interval"]
        markers: dict[str, Json] = {
            "route": {"ref": location["routeRef"], "stopRef": location["stopRef"], "station": location["station"], "segmentM": location["segmentM"]},
            "plan": location["plan"],
            "world": location["world"],
            "timeline": interval,
            "scenario": location["scenario"],
        }
        rows.append(
            {"beatId": beat["beatId"], "phase": beat["phase"], "locationSha256": beat["locationSha256"], "active": beat["active"],
             "views": markers, "caption": beat["caption"],
             "evidenceStatus": "unavailable" if beat["evidence"] is None else beat["evidence"]["ratingStatus"]}
        )  # fmt: skip
    result: dict[str, Json] = {
        "schema": "scenographist-model.affect-inspector/v1", "reviewSha256": review["sha256"], "viewOrder": VIEWS,
        "columnOrder": ["phase", "route", "plan", "world", "timeline", "scenario", "caption", "evidenceStatus"],
        "focus": review["selection"]["focus"], "rows": rows, "audience": "private-workspace",
    }  # fmt: skip
    packet.read()
    return {**result, "sha256": digest_of(result)}


def linked_focus(packet: Packet, *, view: str, beat_id: str, review_sha256: str, generation: int) -> dict[str, Json]:
    """Resolve keyboard and canvas selection to the same frozen beat."""
    review: dict[str, Any] = packet.read()
    need(view in VIEWS and review_sha256 == review["sha256"] and type(generation) is int and review["generation"] == generation,
         "HANDOFF_FOCUS", "stale or foreign Studio selection")  # fmt: skip
    for row in review["beats"]:
        if row["beatId"] == beat_id:
            return {"view": view, "beatId": beat_id, "locationSha256": row["locationSha256"], "reviewSha256": review_sha256}
    raise Refusal("HANDOFF_FOCUS", "the selected beat is not part of this review")


def linked_element(
    packet: Packet,
    *,
    view: str,
    element_ref: str,
    review_sha256: str,
    generation: int,
) -> dict[str, Json]:
    """Link the existing authorized inspector selection to a beat at the captured wall time."""
    review: dict[str, Any] = packet.read()
    need(review_sha256 == review["sha256"] and type(generation) is int and review["generation"] == generation,
         "HANDOFF_FOCUS", "session changed before this view selection")  # fmt: skip
    # Image and section picks arrive with the element already resolved by the dimensional inspector.
    # Their affect handoff uses the bound world anchor instead of inventing camera/depth coordinates.
    target = "world" if view in ("image", "section") else view
    choices = [
        row["beatId"]
        for row in review["beats"]
        if row["active"]
        and (
            element_ref == row["location"]["stopRef"]
            or element_ref in row["elementRefs"]
            or (target == "timeline" and any(link["ref"] == element_ref for link in row["cues"]))
        )
    ]
    need(len(choices) == 1, "HANDOFF_FOCUS", "selection has no unique active authorized beat")
    return linked_focus(packet, view=target, beat_id=choices[0], review_sha256=review_sha256, generation=generation)
