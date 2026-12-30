import assert from "node:assert/strict";
import test from "node:test";
import { readRerankReply } from "../../src/retrieval/rerank-worker.ts";

test("a rerank answer must belong to this request and preserve every opaque row", () => {
  const binding = "a".repeat(64), scorer = "b".repeat(64);
  const raw = { schema: "sceno.model.rerank-reply/v1", binding, scorer, order: [1, 0, 2], scores: [1, 0.25] };
  assert.deepEqual(readRerankReply(JSON.stringify(raw), 3, binding, scorer), raw);
  for (const change of [{ binding: scorer }, { scorer: binding }, { order: [1, 1, 0] }, { order: [1, 0, 3] }, { order: [1, 0] }, { order: [1, 2, 0], scores: [1] }, { scores: [0.25, 1] }, { scores: [1, 1] }, { scores: [Infinity] }]) {
    assert.throws(() => readRerankReply(JSON.stringify({ ...raw, ...change }), 3, binding, scorer), /rerank-/);
  }
});

if (process.env["SCENO_RERANK_PYTHON"] || process.env["SCENO_ML_PYTHON"]) await import("./rerank-worker.integration.ts");
