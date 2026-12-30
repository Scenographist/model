import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { NativeWorker } from "../../src/native/worker.ts";
import { digestOf, sha256 } from "../../src/research/canonical.ts";
import type { Projection } from "../../src/research/projection.ts";
import { RERANK_CAPABILITY, readRerankReply, rerankInWorker, type RerankScope } from "../../src/retrieval/rerank-worker.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const example = JSON.parse(readFileSync(root + "contracts/native-compute/capabilities/retrieval-embed.cases.v1.json", "utf8")) as { projection: string };
const given = JSON.parse(example.projection) as Projection;
const python = process.env["SCENO_RERANK_PYTHON"];
const texts = ["hall lighting", "pine needles", "hall lighting plan"];
function makeProjection(samples: readonly string[]): Projection {
  const { digest: _, ...metadata } = given;
  const items = samples.map((text, i) => ({ ...given.items[0]!, id: `c_${i.toString(16).padStart(32, "0")}`, subject: digestOf([i, text]), text, textSha256: sha256(text) }));
  const body = { ...metadata, use: "evaluate" as const, items };
  return { ...body, digest: digestOf(body) };
}
const question = "hall lighting plan", projection = makeProjection(texts);
const code = (want: string) => (e: unknown): boolean => (e as { code?: string }).code === want;

async function start(): Promise<NativeWorker> {
  assert.ok(python);
  const args = ["-s", "-B", "-c", "from scenographist_ml.protocol import serve; from scenographist_ml.retrieval.rerank_worker import overlap_worker; serve(overlap_worker('a', 'synthetic', now_ms=lambda: 1000))"];
  const launch = process.env["SCENO_RERANK_CONFINED"] === "1"
    ? { command: "/usr/bin/bwrap", args: ["--unshare-all", "--die-with-parent", "--new-session", "--cap-drop", "ALL", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--chdir", root + "ml", python, ...args] }
    : { command: python, args };
  return NativeWorker.start({ ...launch, cwd: root + "ml", env: { PYTHONPATH: root + "ml/src" }, runtime: { name: "sceno-overlap", version: "1" }, evidence: ["computed"], capabilities: [RERANK_CAPABILITY] });
}
const scopeOf = (worker: NativeWorker): RerankScope => ({ account: "a", project: "synthetic", profile: { id: "sceno-overlap", revision: "1", sha256: worker.ready.build }, epoch: () => 4, now: () => 1_000 });

test("a rerank answer must belong to this request and preserve every opaque row", () => {
  const binding = "a".repeat(64), scorer = "b".repeat(64);
  const raw = { schema: "sceno.model.rerank-reply/v1", binding, scorer, order: [1, 0, 2], scores: [1, 0.25] };
  assert.deepEqual(readRerankReply(JSON.stringify(raw), 3, binding, scorer), raw);
  for (const change of [{ binding: scorer }, { scorer: binding }, { order: [1, 1, 0] }, { order: [1, 0, 3] }, { order: [1, 0] }, { order: [1, 2, 0], scores: [1] }, { scores: [0.25, 1] }, { scores: [1, 1] }, { scores: [Infinity] }]) {
    assert.throws(() => readRerankReply(JSON.stringify({ ...raw, ...change }), 3, binding, scorer), /rerank-/);
  }
});

test("the Python child agrees with direct arithmetic and returns no record text", { skip: !python && "set SCENO_RERANK_PYTHON" }, async (t) => {
  const worker = await start();
  t.after(() => worker.close());
  const sent = [1, 0, 2], child = spawnSync(python!, ["-B", "-c", `import sys,json
from scenographist_ml.retrieval.rerank import OverlapScorer, rerank
q, texts = json.load(sys.stdin)
v = rerank(OverlapScorer(), q, texts, project='synthetic', epoch=4, now_ms=lambda: 1000)
print(json.dumps([v.order, v.scores]))`], { encoding: "utf8", input: JSON.stringify([question, sent.map(i => texts[i])]), env: { PYTHONPATH: root + "ml/src", PATH: "/usr/bin:/bin" } });
  assert.equal(child.status, 0, child.stderr);
  const got = await rerankInWorker(worker, scopeOf(worker), { question, order: sent, allowed: () => true, allowedSource: () => true, read: () => projection });
  assert.deepEqual([got.order, got.scores], JSON.parse(child.stdout));
  assert.deepEqual(got.order, [2, 1, 0]);
  assert.doesNotMatch(JSON.stringify(got), /lighting|pine|plan/);
});

test("refusal, withdrawal and cancellation never release partial order from the child", { skip: !python && "set SCENO_RERANK_PYTHON" }, async (t) => {
  const worker = await start();
  t.after(() => worker.close());
  let live = false, reads = 0, peakBytes: number | null = null;
  const scope = scopeOf(worker), work = { question, allowed: () => live, allowedSource: () => true, read: () => { reads++; return projection; } };
  await assert.rejects(rerankInWorker(worker, scope, work), code("access-withdrawn"));
  assert.equal(reads, 0);
  live = true;
  await assert.rejects(rerankInWorker(worker, { ...scope, account: "other" }, work), code("RERANK_SCOPE"));
  await assert.rejects(rerankInWorker(worker, { ...scope, profile: { ...scope.profile, sha256: "f".repeat(64) } }, work), /PROFILE_NOT_SERVED|rerank-refused/i);
  await assert.rejects(rerankInWorker(worker, scope, { ...work, read: () => makeProjection(["x".repeat(32_769)]) }), /PROJECTION|rerank-/i);
  await assert.rejects(rerankInWorker({ ask: async input => { const r = await worker.ask(input); live = false; return r; } }, scope, work), code("access-withdrawn"));
  live = true;
  const stop = new AbortController();
  await assert.rejects(rerankInWorker({ ask: async input => { const r = await worker.ask(input); stop.abort(); return r; } }, scope, { ...work, signal: stop.signal }), { name: "AbortError" });
  const elapsed: number[] = [];
  for (let i = 0; i < 20; i++) {
    const begin = performance.now();
    const answer = await rerankInWorker({ ask: async input => { const r = await worker.ask(input); peakBytes = r.response.usage.peakMemoryBytes; return r; } }, scope, work);
    assert.deepEqual(answer.order, [2, 0, 1]);
    elapsed.push(performance.now() - begin);
  }
  elapsed.sort((a, b) => a - b);
  t.diagnostic(JSON.stringify({ fixture: true, rows: 3, samples: 20, p50Ms: elapsed[9], p95Ms: elapsed[18], peakBytes }));
});

test("the development replay distinguishes successful ordering from evidence for an answer", { skip: !python && "set SCENO_RERANK_PYTHON" }, async (t) => {
  const worker = await start();
  t.after(() => worker.close());
  const noise = ["pine deck", "oak joint", "wool curtain", "iron base", "shelf depth", "map storage"];
  const cases = [
    { rows: [...noise, "gallery door width"], question: "gallery door width", evidence: 6, answerable: true },
    { rows: ["seat row spacing", ...noise], question: "seat row spacing", evidence: 0, answerable: true },
    { rows: ["the plinth is brass", ...noise], question: "what metal secures the canopy", evidence: null, answerable: true },
    { rows: ["marble bracket sample", ...noise], question: "marble bracket approval", evidence: null, answerable: false },
  ];
  const initial: number[] = [], reordered: number[] = [];
  let abstentions = 0, necessaryAbstentions = 0, unsupportedIfRanked = 0;
  for (const sample of cases) {
    const shortlist = makeProjection(sample.rows);
    const order = sample.rows.map((_, i) => i);
    const ranked = await rerankInWorker(worker, scopeOf(worker), {
      question: sample.question, order, allowed: () => true, allowedSource: () => true, read: () => shortlist,
    });
    if (sample.answerable) {
      initial.push(sample.evidence === null ? 0 : order.indexOf(sample.evidence) + 1);
      reordered.push(sample.evidence === null ? 0 : ranked.order.indexOf(sample.evidence) + 1);
    }
    // Fixture expectations are independent of any scoring arm. The transport emits no answer.
    abstentions += Number(sample.evidence === null);
    necessaryAbstentions += Number(!sample.answerable);
    unsupportedIfRanked += Number(sample.evidence === null && ranked.order.length > 0);
  }
  const summary = (ranks: number[]) => ({
    recallAt5: ranks.filter(rank => rank > 0 && rank <= 5).length / ranks.length,
    mrrAt10: ranks.reduce((sum, rank) => sum + (rank > 0 && rank <= 10 ? 1 / rank : 0), 0) / ranks.length,
  });
  assert.deepEqual(initial, [7, 1, 0]);
  assert.deepEqual(reordered, [1, 1, 0]);
  assert.equal(unsupportedIfRanked, 2);
  t.diagnostic(JSON.stringify({ fixture: "authored-development", incumbent: summary(initial), reranked: summary(reordered),
    abstentions, necessaryAbstentions, unsupportedIfRanked, answersReleased: 0 }));
});

test("the same warm shortlist refuses when a single source loses its grant", { skip: !python && "set SCENO_RERANK_PYTHON" }, async (t) => {
  const worker = await start();
  t.after(() => worker.close());
  const scope = scopeOf(worker), denied = projection.items[1]!.id;
  let blocked = false, calls = 0;
  const work = { question, allowed: () => true, allowedSource: ({ id }: { id: string }) => !blocked || id !== denied, read: () => projection };
  const channel = { ask: async (input: Parameters<NativeWorker["ask"]>[0]) => { calls++; return worker.ask(input); } };
  assert.equal((await rerankInWorker(channel, scope, work)).order.length, projection.items.length);
  await assert.rejects(rerankInWorker({ ask: async input => {
    const reply = await channel.ask(input);
    blocked = true;
    return reply;
  } }, scope, work), code("access-withdrawn"));
  await assert.rejects(rerankInWorker(channel, scope, work), code("access-withdrawn"));
  assert.equal(calls, 2);
});
