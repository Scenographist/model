// Explicit opt-in integration. The ordinary Node-only runner has no Python environment.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { tensor } from "../../src/native/frame.ts";
import { NativeWorker } from "../../src/native/worker.ts";
import { canonicalJson, digestOf } from "../../src/research/canonical.ts";
import type { Projection } from "../../src/research/projection.ts";
import { embedRequest, readEmbedding, type EmbedAsk, type EncoderIdentity } from "../../src/retrieval/embedding.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const dir = root + "contracts/native-compute/capabilities/";
const examples = JSON.parse(readFileSync(dir + "retrieval-embed.cases.v1.json", "utf8")) as {
  projection: string;
  answers: { request: string; reply: string; buffers: Record<string, string> }[];
};
const schema = JSON.parse(readFileSync(dir + "retrieval-embed.v1.json", "utf8")) as { request: unknown; reply: unknown };

test("a Python embedding worker returns the three shared examples through the native channel", async () => {
  const python = process.env["SCENO_EMBED_PYTHON"], version = process.env["SCENO_EMBED_NUMPY"];
  assert.ok(python && version, "set SCENO_EMBED_PYTHON and SCENO_EMBED_NUMPY to the test interpreter and its NumPy version");
  const capability = { name: "retrieval.embed", version: 1 };
  const worker = await NativeWorker.start({
    command: python, args: ["-s", "-B", "-m", "tests.retrieval.test_worker"], cwd: root + "ml",
    env: { PYTHONPATH: root + "ml/src" }, runtime: { name: "sceno-hash", version: "1" },
    evidence: ["computed"], capabilities: [capability], startMs: 10000,
  });
  try {
    for (const example of examples.answers) {
      const { dtype, question } = JSON.parse(example.request) as Pick<EmbedAsk, "dtype" | "question">;
      const projection = example.buffers["vectors"] ? JSON.parse(examples.projection) as Projection : null;
      const ask: EmbedAsk = { project: "synthetic", epoch: 4, dtype, question, projection };
      const { text, buffers } = embedRequest(ask);
      const expected = JSON.parse(example.reply) as { identity: EncoderIdentity };
      expected.identity = { ...expected.identity, build: "numpy " + version };
      const sha256 = digestOf(expected.identity);
      assert.equal(worker.ready.build, sha256);
      const { response, tensors } = await worker.ask({
        caller: { accountId: "a", projectId: ask.project }, scene: null, capability,
        profile: { id: "sceno-hash", revision: "1", sha256 },
        budget: { maxWallMs: 5000, maxMemoryBytes: 2 ** 30, maxOutputBytes: 2 ** 20 },
        input: { schemaId: "embed.request.v1", schemaSha256: digestOf(schema.request), text },
        output: { schemaId: "embed.reply.v1", schemaSha256: digestOf(schema.reply) },
        tensors: Object.entries(buffers).map(([name, data]) => tensor(name, "u8", [data.length], data)),
      });
      assert.equal(response.status, "completed");
      assert.ok(response.output);
      assert.equal(response.output.text, canonicalJson(expected));
      for (const t of tensors) {
        assert.equal(t.dtype, dtype === "float16" ? "f16" : "f32");
        assert.deepEqual(t.shape, [t.name === "vectors" ? 3 : Number(question !== "🎭"), 64]);
        assert.equal(Buffer.from(t.data).toString("hex"), example.buffers[t.name]);
      }
      const result = readEmbedding(ask, sha256, response.output.text, Object.fromEntries(tensors.map(t => [t.name, t.data])));
      assert.equal(result.vectors.size, projection ? 3 : 0);
      assert.equal(result.question !== null, question === "Prüfstück lamp");
    }
  } finally { await worker.close(); }
});
