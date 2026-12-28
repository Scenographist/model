"""The signature and every condition of a training grant. The keys here are made for one test and thrown away."""

import base64
import json
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.ec import SECP256R1, generate_private_key
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from scenographist_ml.canonical import digest_of, parse_json
from scenographist_ml.errors import Refusal
from scenographist_ml.ranker import authority as module
from scenographist_ml.ranker.authority import (
    MAX_GRANT_MS,
    REVIEWED_AUTHORITY,
    SIGNED_SCHEMA,
    Authority,
    _genuine,
    draft,
    grant_message,
    key_id,
    machine_fingerprint,
    signed,
)
from scenographist_ml.ranker.config import Recipe, read_recipe
from scenographist_ml.ranker.grant import Request

ROOT = Path(__file__).resolve().parents[3]
RECIPE: Recipe = read_recipe(parse_json((ROOT / "ml/configs/compact-set.v1.json").read_bytes()))
REQUEST = Request(RECIPE.digest(), "b" * 64, "c" * 40, "d" * 64)
NOW = 1_800_000_000_000


def refused(reason: str) -> Any:
    return pytest.raises(Refusal, match=rf"^TRAINING_NOT_AUTHORIZED: .*{reason}")


class Issuer:
    """A made-up authority. Whatever it signs is worth nothing outside of the test that made it."""

    def __init__(self) -> None:
        self.key = Ed25519PrivateKey.generate()
        self.der = self.key.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)
        self.now, self.stop, self.approvals = 1, False, set[str]()
        self.authority = Authority({key_id(self.der): self.der}, lambda: self.now, lambda d: d in self.approvals, lambda: self.stop)

    def grant(self, **changes: Any) -> dict[str, Any]:
        whole: dict[str, Any] = {
            **draft(REQUEST, RECIPE), "requestedBy": "agent", "approvedBy": "owner", "epoch": 1, "notBefore": NOW - 1000, "expiresAt": NOW + 1000,
        }  # fmt: skip
        whole["dataRights"] = {**whole["dataRights"], "reviewedBy": "reviewer"}
        for path, value in changes.items():
            outer, _, inner = path.partition("__")
            whole[outer] = {**whole[outer], inner: value} if inner else value
        return whole

    def sign(self, grant: dict[str, Any], *, approve: bool = True) -> dict[str, Any]:
        if approve:
            self.approvals.add(digest_of(grant))
        signature = base64.b64encode(self.key.sign(grant_message(grant))).decode()
        return {"schema": SIGNED_SCHEMA, "keyId": key_id(self.der), "grant": grant, "signature": signature}

    def ask(self, document: object, request: Request = REQUEST, *, recipe: Recipe = RECIPE, parameters: int = 6000, at: int = NOW) -> str:
        return signed(document, recipe, self.authority, parameters=parameters, now_ms=lambda: at)(request).reference


def test_nobody_has_reviewed_an_authority() -> None:
    issuer = Issuer()
    assert REVIEWED_AUTHORITY is None
    with refused("nobody has reviewed an authority"):
        signed(issuer.sign(issuer.grant()), RECIPE, REVIEWED_AUTHORITY, parameters=1)(REQUEST)


def test_a_signed_and_approved_grant_counts_until_it_is_taken_back() -> None:
    issuer = Issuer()
    document = issuer.sign(issuer.grant())
    assert issuer.ask(document) == digest_of(document["grant"])
    issuer.stop = True
    with refused("kill switch"):
        issuer.ask(document)
    issuer.stop, issuer.now = False, 2
    with refused("revoked"):
        issuer.ask(document)
    issuer.now = 1
    issuer.approvals.clear()
    with refused("has not approved"):
        issuer.ask(document)


@pytest.mark.parametrize(("changes", "reason"), [
    ({"purpose": "serving"}, "another purpose"), ({"subject": "model-runtime"}, "another purpose"), ({"egress": "any"}, "another purpose"),
    ({"request__recipeSha256": "0" * 64}, "another run, recipe"), ({"request__dataManifestSha256": "0" * 64}, "another run, recipe"),
    ({"request__codeSha256": "0" * 64}, "another run, recipe"), ({"request__resumeSha256": "0" * 64}, "another run, recipe"),
    ({"dataRights__permits": ["evaluation"]}, "may not be used"), ({"dataRights__basis": "private"}, "may not be used"),
    ({"approvedBy": "AGENT"}, "whoever asked"), ({"dataRights__reviewedBy": "ａｇｅｎｔ"}, "whoever asked"), ({"approvedBy": None}, "not named"),
    ({"machine__fingerprint": "0" * 64}, "another machine"), ({"machine__device": "cuda:0"}, "another machine"),
    ({"budgets__steps": 1}, "more than"), ({"budgets__seconds": 1}, "more than"), ({"budgets__parametersAtMost": 5999}, "more than"),
    ({"budgets__steps": True}, "more than"), ({"notBefore": NOW + 1}, "not valid now"), ({"expiresAt": NOW}, "not valid now"),
    ({"expiresAt": NOW + MAX_GRANT_MS}, "not valid now"), ({"epoch": True}, "revoked"), ({"note": "x"}, "not a closed"),
])  # fmt: skip
def test_a_genuine_grant_for_something_else(changes: dict[str, Any], reason: str) -> None:
    issuer = Issuer()
    with refused(reason):
        issuer.ask(issuer.sign(issuer.grant(**changes)))


def test_what_nobody_signed() -> None:
    issuer, other = Issuer(), Issuer()
    good = issuer.sign(issuer.grant())
    changed = {**good, "grant": {**good["grant"], "epoch": 2}}
    foreign = other.sign(other.grant())
    renamed = {**foreign, "keyId": good["keyId"]}
    for bad in (changed, foreign, renamed, {**good, "signature": ""}, {**good, "signature": None}, {**good, "keyId": None}):
        with refused("did not sign"):
            issuer.ask(bad)
    others: list[object] = [None, [], {}, {**good, "more": 1}]
    for other_document in others:
        with refused("not a closed"):
            issuer.ask(other_document)
    with refused("has not approved"):
        issuer.ask(issuer.sign(issuer.grant(expiresAt=NOW + 5), approve=False))
    # A key listed under another name, and a key of another kind.
    issuer.authority = replace(issuer.authority, keys={good["keyId"]: other.der})
    with refused("did not sign"):
        issuer.ask(good)
    curve = generate_private_key(SECP256R1()).public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)
    issuer.authority = replace(issuer.authority, keys={key_id(curve): curve})
    with refused("did not sign"):
        issuer.ask({**good, "keyId": key_id(curve)})


def test_a_draft_cannot_be_used_as_it_is() -> None:
    issuer = Issuer()
    with refused("not named"):
        issuer.ask(issuer.sign(dict(draft(REQUEST, RECIPE))))
    assert machine_fingerprint() == machine_fingerprint()


def test_the_case_that_node_signed() -> None:
    case = json.loads((ROOT / "contracts/ml/training/grant-case.v1.json").read_text())
    s, der = case["signed"], base64.b64decode(case["publicKey"])
    who = Authority({key_id(der): der}, lambda: 3, lambda _: True, lambda: False)
    assert digest_of(s["grant"]) == case["grantSha256"] and _genuine(who, s["keyId"], s["grant"], s["signature"])
    assert not _genuine(who, s["keyId"], {**s["grant"], "epoch": 4}, s["signature"])
    assert not hasattr(module, "issue") and not hasattr(module, "sign")
