from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.canonical import parse_json, sha256_hex
from scenographist_ml.errors import Refusal
from scenographist_ml.service.creative_contract import (
    Answer,
    Availability,
    Decoded,
    Limits,
    Media,
    Peer,
    Receipt,
    Reference,
    Region,
    Scope,
    Work,
    prepare,
)

DIR = Path(__file__).parents[4] / "contracts/experience/service/creative_contract"
ROWS = parse_json((DIR / "cases.v1.json").read_bytes())["peerPairs"]
SCOPE = Scope("account", "gallery", "request", "b" * 64, "storyboard", "a" * 64, "f" * 64, 1, "design-reference")
LIMITS = Limits(6, 100, 200, 200)
PEER = Peer(frozenset({1, 2}), frozenset({"observation", "proposal"}), LIMITS)
PAYLOAD = b"fixture-media"
MIMES: dict[Media, str] = {
    "image": "image/png", "sketch": "image/jpeg", "plan": "application/json",
    "document": "text/plain", "audio": "audio/wav", "video": "video/mp4",
}  # fmt: skip
READY: dict[Media, Availability] = dict.fromkeys(MIMES, "ready")


def ref(kind: Media = "image") -> Reference:
    return Reference(kind, sha256_hex(PAYLOAD), SCOPE, kind, MIMES[kind], "observe", 2, len(PAYLOAD), 20, "d" * 64)


def options(resolver: Callable[[Reference], Decoded] | None = None) -> dict[str, Any]:
    return {
        "current": lambda: SCOPE,
        "cancelled": lambda: False,
        "allowed": lambda *_: True,
        "now_ms": lambda: 1,
        "resolve": resolver or (lambda _: Decoded(PAYLOAD, 17)),
    }


@pytest.mark.parametrize("row", ROWS)
def test_peer_pairs(row: dict[str, Any]) -> None:
    seen: list[Media] = []

    def get(reference: Reference) -> Decoded:
        seen.append(reference.media)
        return Decoded(PAYLOAD, 17)

    work = Work(SCOPE, tuple(ref(media) for media in row["media"]), row["result"], 12)
    client, policy = (replace(PEER, versions=frozenset(row[k])) for k in ("client", "policy"))
    if "refuse" in row:
        with pytest.raises(Refusal, match=row["refuse"]):
            prepare(work, client, policy, READY, **options(get))
        assert not seen
    else:
        offer = prepare(work, client, policy, READY, **options(get))
        assert offer.version == row["version"] and seen == row["media"]
        assert (offer.transferred, offer.decoded) == (len(PAYLOAD) * len(seen), 17 * len(seen))


@pytest.mark.parametrize(
    ("changed", "code"),
    [
        (replace(ref(), scope=replace(SCOPE, account="other")), "REFERENCE_SCOPE"),
        (replace(ref(), scope=replace(SCOPE, project="other")), "REFERENCE_SCOPE"),
        (replace(ref(), expires_ms=1), "REFERENCE_SCOPE"),
        (replace(ref(), decoded_limit=201), "CONTEXT_LIMIT"),
        (replace(ref(), bytes=101), "CONTEXT_LIMIT"),
        (replace(ref(), mime="text/html"), "MEDIA_UNSUPPORTED"),
        (replace(ref(), region=Region("ms", 0, 100), transform="sample"), "REGION_REFUSED"),
        (replace(ref(), id="https://invalid"), "REFERENCE_SHAPE"),
    ],
)
def test_invalid_reference_is_never_read(changed: Reference, code: str) -> None:
    calls: list[Reference] = []

    def read(r: Reference) -> Decoded:
        calls.append(r)
        return Decoded(PAYLOAD, 17)

    with pytest.raises(Refusal, match=code):
        prepare(Work(SCOPE, (ref("audio"), changed), "proposal", 12), PEER, PEER, READY, **options(read))
    assert not calls


def test_metadata_only_is_explicit() -> None:
    with pytest.raises(Refusal, match="CAPABILITY_UNAVAILABLE"):
        prepare(Work(SCOPE, (ref(),), "observation", 12), PEER, PEER, {**READY, "image": "metadata-only"}, **options())


@pytest.mark.parametrize("result,code", [(Decoded(b"altered-bytes", 17), "REFERENCE_DIGEST"), (Decoded(PAYLOAD, 21), "DECODE_LIMIT")])
def test_bad_resolution_cannot_reach_next_source(result: Decoded, code: str) -> None:
    read: list[str] = []

    def get(r: Reference) -> Decoded:
        read.append(r.id)
        return result

    with pytest.raises(Refusal, match=code):
        prepare(Work(SCOPE, (ref(), ref("video")), "proposal", 12), PEER, PEER, READY, **options(get))
    assert read == ["image"]


@pytest.mark.parametrize("fault", ["cancelled", "withdrawn", "changed"])
def test_mid_read_fault_prevents_extra_reads_or_result(fault: str) -> None:
    read: list[str] = []

    def get(r: Reference) -> Decoded:
        read.append(r.id)
        return Decoded(PAYLOAD, 17)

    args = options(get)
    if fault == "cancelled":
        args["cancelled"] = lambda: bool(read)
    elif fault == "withdrawn":
        args["allowed"] = lambda *_: not read
    else:
        args["current"] = lambda: replace(SCOPE, plan="1" * 64) if read else SCOPE
    with pytest.raises(Refusal, match={"cancelled": "CANCELLED", "withdrawn": "REFERENCE_WITHDRAWN", "changed": "STALE_PLAN"}[fault]):
        prepare(Work(SCOPE, (ref(), ref("video")), "proposal", 12), PEER, PEER, READY, **args)
    assert read == ["image"]


def test_release_is_bound_and_at_most_once() -> None:
    args = options()
    offer = prepare(Work(SCOPE, (ref(),), "proposal", 12), PEER, PEER, READY, **args)
    del args["resolve"]
    answer = Answer(SCOPE.request, offer.digest(), "proposal", ("image",), "c" * 64, 40)
    receipt = Receipt(offer)
    with pytest.raises(Refusal, match="STALE_PLAN"):
        receipt.accept(
            answer,
            current=lambda: replace(SCOPE, request_digest="2" * 64),
            cancelled=args["cancelled"],
            allowed=args["allowed"],
            now_ms=args["now_ms"],
        )
    with pytest.raises(Refusal, match="REFERENCE_WITHDRAWN"):
        receipt.accept(answer, current=args["current"], cancelled=args["cancelled"], allowed=lambda *_: False, now_ms=args["now_ms"])
    with pytest.raises(Refusal, match="RESPONSE_REFERENCE"):
        receipt.accept(replace(answer, referenced=("foreign",)), **args)

    def try_once(_: int) -> str:
        try:
            receipt.accept(answer, **args)
        except Refusal as fault:
            return fault.code
        return "accepted"

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(try_once, [1, 2])) == ["DUPLICATE_RESPONSE", "accepted"]
