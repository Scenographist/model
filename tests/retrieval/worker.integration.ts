// Explicit opt-in integration. The ordinary Node-only runner has no Python environment.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { tensor } from "../../src/native/frame.ts";
import { NativeWorker } from "../../src/native/worker.ts";
import { canonicalJson, digestOf, sha256 } from "../../src/research/canonical.ts";
import type { Projection } from "../../src/research/projection.ts";
import { EMBED_CAPABILITY as capability, EmbedProcess } from "../../src/retrieval/embed-worker.ts";
import { embedRequest, readEmbedding, type EmbedAsk, type EncoderIdentity } from "../../src/retrieval/embedding.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const dir = root + "contracts/native-compute/capabilities/";
const examples = JSON.parse(readFileSync(dir + "retrieval-embed.cases.v1.json", "utf8")) as {
  projection: string;
  answers: { request: string; reply: string; buffers: Record<string, string> }[];
};
const schema = JSON.parse(readFileSync(dir + "retrieval-embed.v1.json", "utf8")) as { request: unknown; reply: unknown };

/** Without a network and with nothing to write to. Only where the system lets an ordinary user do that. */
const confined = (python: string, args: string[]) => ({ command: "/usr/bin/bwrap", args: ["--unshare-all", "--die-with-parent", "--new-session", "--cap-drop", "ALL", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--chdir", root + "ml", python, ...args] });
function start(bare = false): Promise<NativeWorker> {
  const python = process.env["SCENO_EMBED_PYTHON"];
  assert.ok(python, "set SCENO_EMBED_PYTHON and SCENO_EMBED_NUMPY to the test interpreter and its NumPy version");
  const args = ["-s", "-B", "-m", "tests.retrieval.test_worker"];
  return NativeWorker.start({
    ...(bare ? { command: python, args } : confined(python, args)), cwd: root + "ml",
    env: { PYTHONPATH: root + "ml/src" }, runtime: { name: "sceno-hash", version: "1" },
    evidence: ["computed"], capabilities: [capability], startMs: 10000,
  });
}
function identityHere(): string {
  const { identity } = JSON.parse(examples.answers[0]!.reply) as { identity: EncoderIdentity };
  return digestOf({ ...identity, build: `numpy ${process.env["SCENO_EMBED_NUMPY"]}` });
}
const given = JSON.parse(examples.projection) as Projection;

test("a Python embedding worker returns the three shared examples through the native channel", async () => {
  const version = process.env["SCENO_EMBED_NUMPY"];
  assert.ok(version, "set SCENO_EMBED_NUMPY");
  const worker = await start(true);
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

test("the consumer works with a confined process, and a withdrawal ends it", async (t) => {
  if (!existsSync("/usr/bin/bwrap") || spawnSync("/usr/bin/bwrap", ["--unshare-all", "--ro-bind", "/", "/", "/bin/true"]).status !== 0) return t.skip("no bubblewrap here");
  const pids: number[] = [], rights = { epoch: 4, live: true };
  const embed = new EmbedProcess({
    start: async () => { const w = await start(); pids.push(w.pid!); return w; }, account: "a", project: "synthetic",
    profile: { id: "sceno-hash", revision: "1", sha256: identityHere() }, epoch: () => rights.epoch, now: () => 1000,
  });
  const work = { projection: () => given, question: "Prüfstück lamp", allowed: () => rights.live }, code = (want: string) => (e: unknown) => (e as { code?: string }).code === want;
  const first = await embed.embed(work);
  assert.equal(first.vectors.size, 3);
  assert.ok(first.question);
  // Taken away while the process works.
  const running = embed.embed(work);
  await new Promise((r) => { setImmediate(r); });
  rights.live = false;
  await Promise.all([assert.rejects(running, code("access-withdrawn")), embed.withdraw()]);
  assert.throws(() => process.kill(pids[0]!, 0), "the process is gone");
  await assert.rejects(embed.embed(work), code("access-withdrawn"));
  assert.equal(pids.length, 1);
  rights.live = true;
  assert.deepEqual([...(await embed.embed(work)).vectors], [...first.vectors]);
  assert.equal(pids.length, 2);
  // Another project's texts and another encoder are refused by the worker itself.
  const foreign = new EmbedProcess({ start: () => start(), account: "a", project: "other", profile: { id: "sceno-hash", revision: "1", sha256: identityHere() }, epoch: () => 4, now: () => 1000 });
  await assert.rejects(foreign.embed({ question: "lamp", allowed: () => true }), code("EMBED_SCOPE"));
  await Promise.all([foreign.close(), embed.close()]);
});

test("sizes and times of real round trips", async (t) => {
  let peakMemoryBytes = 0;
  const embed = new EmbedProcess({ start: async () => {
    const worker = await start(true);
    return { get problem() { return worker.problem; }, close: () => worker.close(), ask: async input => {
      const result = await worker.ask(input);
      peakMemoryBytes = Math.max(peakMemoryBytes, result.response.usage.peakMemoryBytes ?? 0);
      return result;
    } };
  }, account: "a", project: "synthetic", profile: { id: "sceno-hash", revision: "1", sha256: identityHere() }, epoch: () => 4, now: () => 1000 });
  const before = performance.now();
  await embed.embed({ question: "warm", allowed: () => true });
  const rows: Record<string, unknown>[] = [{ start: Math.round(performance.now() - before) }];
  for (const n of [1, 32, 128]) {
    // Every record has words of its own, so nothing is reused inside a batch.
    const items = Array.from({ length: n }, (_, i) => { const text = Array.from({ length: 60 }, (__, w) => `word${n}x${i}x${w}`).join(" "); return { ...given.items[0]!, id: `c_${i.toString(16).padStart(32, "0")}`, subject: digestOf([n, i]), text, textSha256: sha256(text) }; });
    const { digest: _, ...open } = { ...given, items }, projection = { ...open, digest: digestOf(open) } as Projection, ms: number[] = [];
    // The first one is computed and the others come out of the cache.
    for (let i = 0; i < 21; i++) { const at = performance.now(); assert.equal((await embed.embed({ projection: () => projection, allowed: () => true })).vectors.size, n); ms.push(performance.now() - at); }
    const warm = ms.slice(1).sort((a, b) => a - b);
    rows.push({ rows: n, vectorBytes: n * 256, computedMs: +ms[0]!.toFixed(1), reusedMsMiddle: +warm[9]!.toFixed(1), reusedMs95: +warm[18]!.toFixed(1), peakMemoryBytes });
  }
  assert.ok(peakMemoryBytes > 0);
  await embed.close();
  t.diagnostic(JSON.stringify(rows));
});
