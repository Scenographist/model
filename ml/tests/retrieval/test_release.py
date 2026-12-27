"""Recheck the records after embedding, including while a question is being processed."""

import hashlib
import json
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

from scenographist_ml.canonical import canonical
from scenographist_ml.errors import Refusal
from scenographist_ml.ingest import ProjectionStore, read_projection
from scenographist_ml.retrieval import HashEncoder, embed
from scenographist_ml.retrieval.capability import EmbedCapability

CASES = Path(__file__).parents[3] / "contracts/native-compute/capabilities/retrieval-embed.cases.v1.json"


class ReleaseTests(unittest.TestCase):
    def setUp(self) -> None:
        self.cases = json.loads(CASES.read_text("utf-8"))
        self.raw = self.cases["projection"].encode()
        self.now = 1000
        self.store = ProjectionStore()
        self.worker = EmbedCapability(HashEncoder(64), store=self.store, now_ms=lambda: self.now)
        self.ask = self.cases["answers"][0]["request"]
        self.buffers = {"projection": self.raw}
        self.projection = read_projection(self.raw, project="synthetic", use="embed", now_ms=self.now)

    def test_expiry_at_release_including_cache_hits(self) -> None:
        for warm in (False, True):
            with self.subTest(warm=warm):
                self.now = self.projection.issued_at
                if warm:
                    self.worker.handle("synthetic", self.ask, self.buffers)

                first_check = True

                def expire() -> None:
                    nonlocal first_check
                    if first_check:
                        first_check = False
                        return
                    if self.store.held():
                        self.now = self.projection.expires_at

                with self.assertRaisesRegex(Refusal, "RIGHTS_EXPIRED"):
                    self.worker.handle("synthetic", self.ask, self.buffers, expire)
                self.assertEqual(self.store.held(), 0)

    def test_dropped_while_question_is_being_embedded(self) -> None:
        def withdraw() -> None:
            if self.store.held():
                self.store.drop("synthetic", self.projection.digest)

        with self.assertRaisesRegex(Refusal, "NOT_HELD|ACCESS_WITHDRAWN"):
            self.worker.handle("synthetic", self.ask, self.buffers, withdraw)
        self.assertEqual(self.store.held(), 0)
        self.assertEqual(json.loads(self.worker.handle("synthetic", self.ask, {})[0])["question"], "embedded")

    def test_same_epoch_replacement(self) -> None:
        def replace_records() -> None:
            if self.store.held():
                self.store.receive(replace(self.projection, digest="f" * 64))

        with self.assertRaisesRegex(Refusal, "ACCESS_WITHDRAWN"):
            self.worker.handle("synthetic", self.ask, self.buffers, replace_records)

    def test_new_epoch(self) -> None:
        def revoke() -> None:
            if self.store.held():
                self.store.revoke("synthetic", self.projection.epoch + 1)

        with self.assertRaisesRegex(Refusal, "NOT_HELD|ACCESS_WITHDRAWN"):
            self.worker.handle("synthetic", self.ask, self.buffers, revoke)
        self.assertEqual(self.store.held(), 0)

    def test_all_shared_responses_still_match(self) -> None:
        for case in self.cases["answers"]:
            raw, matrices = self.worker.handle("synthetic", case["request"], self.buffers if "vectors" in case["buffers"] else {})
            reply = json.loads(raw)
            reply["identity"]["build"] = "numpy"
            self.assertEqual(canonical(reply), case["reply"])
            self.assertEqual({name: row.tobytes().hex() for name, row in matrices.items()}, case["buffers"])

    def test_hashing_recomputes_across_calls(self) -> None:
        encoder = HashEncoder(64)
        with patch.object(embed, "blake2b", wraps=hashlib.blake2b) as digest:
            first = encoder.tokenize("distinctivefixture", question=True)
            calls = digest.call_count
            self.assertGreater(calls, 0)
            self.assertEqual(first, encoder.tokenize("distinctivefixture"))
            self.assertEqual(digest.call_count, 2 * calls)
