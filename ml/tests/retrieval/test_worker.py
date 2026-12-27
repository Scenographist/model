"""Exercise the actual framed loop with the shared synthetic clock and examples."""

import json
import unittest
from pathlib import Path
from typing import Any

from scenographist_ml.canonical import canonical, digest_of
from scenographist_ml.ingest import ProjectionStore
from scenographist_ml.protocol import Tensor, serve
from scenographist_ml.retrieval.worker import hash_worker

from ..protocol.test_serve import Parent

ROOT = Path(__file__).parents[3] / "contracts/native-compute/capabilities"
CASES = json.loads((ROOT / "retrieval-embed.cases.v1.json").read_text("utf-8"))
SCHEMA = json.loads((ROOT / "retrieval-embed.v1.json").read_text("utf-8"))
PROJECTION = CASES["projection"].encode()
RECORDS = Tensor("projection", "u8", (len(PROJECTION),), PROJECTION)


class EmbeddingFrames(unittest.TestCase):
    def setUp(self) -> None:
        self.store = ProjectionStore()
        self.worker = hash_worker("a", "synthetic", self.store, now_ms=lambda: 1000)
        self.parent = Parent(self.worker)
        self.addCleanup(self.parent.close)

    def ask(self, case: int = 0, tensors: tuple[Tensor, ...] = (RECORDS,), **changes: Any) -> None:
        fields = {
            "caller": {"accountId": "a", "projectId": "synthetic"},
            "profile": {"id": "sceno-hash", "revision": "1", "sha256": self.worker.profile_sha256},
            "input": {"schemaId": "embed.request.v1", "schemaSha256": digest_of(SCHEMA["request"]), "text": CASES["answers"][case]["request"]},
            "output": {"schemaId": "embed.reply.v1", "schemaSha256": digest_of(SCHEMA["reply"])},
        }
        self.parent.ask("retrieval.embed", tensors, **(fields | changes))

    def test_examples(self) -> None:
        for i, case in enumerate(CASES["answers"]):
            self.ask(i, (RECORDS,) if "vectors" in case["buffers"] else ())
            frame = self.parent.read()
            self.assertEqual(frame.control["status"], "completed")
            self.assertEqual(frame.control["evidence"]["kind"], "computed")
            value = json.loads(frame.control["output"]["text"])
            self.assertEqual(digest_of(value["identity"]), self.worker.profile_sha256)
            value["identity"]["build"] = "numpy"
            self.assertEqual(canonical(value), case["reply"])
            self.assertEqual({t.name: bytes(t.data).hex() for t in frame.tensors}, case["buffers"])
            for tensor in frame.tensors:
                self.assertEqual(tensor.dtype, "f16" if i == 1 else "f32")
                self.assertEqual(tensor.shape, (3 if tensor.name == "vectors" else int(i == 0), 64))

    def refusal(self, code: str) -> None:
        frame = self.parent.read()
        self.assertEqual(frame.control["error"]["code"], code)
        self.assertIsNone(frame.control["output"])
        self.assertFalse(frame.tensors)

    def test_bounded_populations(self) -> None:
        for count in (1, 32, 128):
            projection = json.loads(CASES["projection"])
            item = projection["items"][0]
            projection["items"] = [{**item, "id": f"c_{i:032x}", "subject": digest_of(str(i))} for i in range(count)]
            del projection["digest"]
            projection["digest"] = digest_of(projection)
            raw = canonical(projection).encode()
            self.ask(tensors=(Tensor("projection", "u8", (len(raw),), raw),))
            frame = self.parent.read()
            self.assertEqual(frame.control["status"], "completed")
            rows = next(t for t in frame.tensors if t.name == "vectors")
            self.assertEqual(rows.shape, (count, 64))
            self.assertEqual(len(rows.data), count * 64 * 4)

    def test_scope_and_schema(self) -> None:
        for account, project in (("b", "synthetic"), ("a", "foreign"), ("a", None)):
            self.ask(caller={"accountId": account, "projectId": project})
            self.refusal("EMBED_SCOPE")
        self.ask(profile={"id": "sceno-hash", "revision": "1", "sha256": "0" * 64})
        self.refusal("PROFILE_NOT_SERVED")
        self.ask(output={"schemaId": "embed.reply.v1", "schemaSha256": "0" * 64})
        self.refusal("EMBED_SCHEMA")
        self.assertEqual(self.store.held(), 0)

    def test_buffers_and_output_limits(self) -> None:
        for bad in (Tensor("other", "u8", (1,), b"x"), Tensor("projection", "u8", (1, 1), b"x"), Tensor("projection", "f32", (1,), b"1234")):
            self.ask(tensors=(bad,))
            self.refusal("EMBED_BUFFER")
        self.ask(budget={"maxWallMs": 5000, "maxMemoryBytes": 2**30, "maxOutputBytes": 10})
        self.refusal("OUTPUT_TOO_LARGE")
        self.store.drop("synthetic", json.loads(CASES["projection"])["digest"])
        self.ask()
        self.refusal("ACCESS_WITHDRAWN")

    def test_cancel_before_dispatch(self) -> None:
        cancellation = "be1e3ad5-4f34-417d-a535-76196b541807"
        self.parent.cancel({"protocol": "scenographist.native-compute/v1", "cancellationId": cancellation})
        self.ask(cancellationId=cancellation)
        self.refusal("CANCELLED")
        self.assertEqual(self.store.held(), 0)


if __name__ == "__main__":
    serve(hash_worker("a", "synthetic", ProjectionStore(), now_ms=lambda: 1000))
