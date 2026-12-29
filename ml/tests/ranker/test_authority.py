"""The signature and every condition of a training grant. The keys here are made for one test and thrown away."""

import base64
import json
import os
import shutil
import subprocess
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.canonical import digest_of, parse_json, sha256_hex
from scenographist_ml.errors import Refusal
from scenographist_ml.ranker import authority as module
from scenographist_ml.ranker.authority import (
    MAX_GRANT_MS,
    REVIEWED_AUTHORITY,
    SIGNED_SCHEMA,
    Authority,
    NativeVerifier,
    draft,
    genuine,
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
BINARY = ROOT / "native/grant-verifier/target/release/sceno-grant-verifier"
ISSUER = Path(__file__).with_name("issuer.mjs")


def verifier() -> NativeVerifier:
    # Missing native build is a test failure, never a skip or a fake success.
    binary = BINARY.resolve(strict=True)
    return NativeVerifier(binary, sha256_hex(binary.read_bytes()))


def node_fixture(command: str, *args: str, data: bytes = b"") -> bytes:
    node = shutil.which(os.environ.get("SCENO_TEST_NODE", "node"))
    assert node is not None, "Node.js is required for the independent signature fixture"
    executable = str(Path(node).resolve(strict=True))
    return subprocess.run([executable, str(ISSUER), command, *args], input=data, capture_output=True, check=True, timeout=5).stdout


def refused(reason: str) -> Any:
    return pytest.raises(Refusal, match=rf"^TRAINING_NOT_AUTHORIZED: .*{reason}")


class Issuer:
    """A made-up authority. Whatever it signs is worth nothing outside of the test that made it."""

    def __init__(self) -> None:
        keys = json.loads(node_fixture("generate"))
        self.key: str = keys["privateKey"]
        self.der = base64.b64decode(keys["publicKey"], validate=True)
        self.now, self.stop, self.approvals = 1, False, set[str]()
        self.authority = Authority({key_id(self.der): self.der}, lambda: self.now, lambda d: d in self.approvals, lambda: self.stop, verifier())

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
        payload = {"key": self.key, "message": base64.b64encode(grant_message(grant)).decode()}
        signature = node_fixture("sign", data=json.dumps(payload).encode()).decode()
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
    curve = base64.b64decode(node_fixture("wrong-key"), validate=True)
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
    who = Authority({key_id(der): der}, lambda: 3, lambda _: True, lambda: False, verifier())
    assert digest_of(s["grant"]) == case["grantSha256"] and genuine(who, s["keyId"], s["grant"], s["signature"])
    assert not genuine(who, s["keyId"], {**s["grant"], "epoch": 4}, s["signature"])
    assert not hasattr(module, "issue") and not hasattr(module, "sign")


def test_verifier_missing_or_changed_refuses(tmp_path: Path) -> None:
    issuer = Issuer()
    doc = issuer.sign(issuer.grant())
    original = verifier()
    for candidate in (
        None,
        NativeVerifier(tmp_path / "missing", original.sha256),
        replace(original, sha256="0" * 64),
        NativeVerifier(Path("relative"), original.sha256),
    ):
        issuer.authority = replace(issuer.authority, native_verifier=candidate)
        with refused("did not sign"):
            issuer.ask(doc)
    symlink = tmp_path / "linked"
    symlink.symlink_to(original.executable)
    issuer.authority = replace(issuer.authority, native_verifier=NativeVerifier(symlink, original.sha256))
    with refused("did not sign"):
        issuer.ask(doc)
