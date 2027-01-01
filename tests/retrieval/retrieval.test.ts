import assert from "node:assert/strict";
import { test } from "node:test";
import { reconcile } from "../../src/research/reconcile.ts";
import { admitted, type Purpose } from "../../src/research/ports.ts";
import { LexicalIndex, coverageReranker, exactRanking, fakeEmbedder, fuse, fusionScores } from "../../src/retrieval/adapters.ts";
import { chunk, claimChunks, intact, subjectOf, symbolChunks, type Chunk } from "../../src/retrieval/corpus.ts";
import { RetrievalEngine, type Answer, type EngineOptions } from "../../src/retrieval/engine.ts";
import { evaluate, type Metrics } from "../../src/retrieval/evaluate.ts";
import { COLUMNS, manifest, reader, syntheticRow, tsv } from "../research/fixtures.ts";
import { CHUNKS, FakeAdmission, QUERIES, SHA, allow, records, supported } from "./fixtures.ts";

const scope = { principal: "p1", project: "synthetic", purpose: "retrieval" as Purpose, commit: SHA };
const engine = (over: Partial<EngineOptions> = {}, chunks: readonly Chunk[] = CHUNKS) => {
  const admission = new FakeAdmission(chunks);
  return { admission, e: new RetrievalEngine({ chunks, policy: allow, admission, now: () => 0, ...over }) };
};
const NOTHING: Answer = { status: "insufficient-evidence", hits: [] };
const sources = (a: Answer) => a.hits.map((h) => h.locator.source);
const claim = (id: string, text: string, over: Partial<Chunk> = {}): Chunk => {
  const { id: _i, textDigest: _t, ...rest } = { kind: "claim" as const, project: "synthetic", domain: "d", keys: [id], text, locator: { source: `register:${id}`, startLine: 1, endLine: 1, revision: "r" },
    version: "1", commit: null, license: null, classification: ["public" as const], conflictGroup: null, ...over } as Chunk;
  return chunk(rest);
};

test("reciprocal rank fusion with k = 60, against values worked out by hand", () => {
  // a: 1/61 + 1/63 = 0.032266, b: 1/62 + 1/61 = 0.032522, c: 1/63 = 0.015873, d: 1/62 = 0.016129
  assert.deepEqual(fuse([["a", "b", "c"], ["b", "d", "a"]]), ["b", "a", "d", "c"]);
  const scores = fusionScores([["a", "b", "c"], ["b", "d", "a"]]);
  for (const [id, value] of [["a", 0.032266], ["b", 0.032522], ["c", 0.015873], ["d", 0.016129]] as const) assert.ok(Math.abs((scores.get(id) ?? 0) - value) < 1e-6, id);
  assert.deepEqual(fuse([["z"], ["y"]]), ["y", "z"]);
  assert.deepEqual(fuse([]), []);
});

test("an exact identifier leads, and ordinary words are not identifiers", () => {
  const { e } = engine();
  assert.equal(sources(e.query({ ...scope, text: "applyBatch" }))[0], "scene/batch.ts");
  assert.equal(sources(e.query({ ...scope, text: "explain SYN-102, please" }))[0], "register:SYN-102");
  const word = claim("grid", "Something else entirely.");
  assert.deepEqual(exactRanking([word], "snap to the grid"), []);
  assert.deepEqual(exactRanking([word], "grid"), [word.id]);
});

test("an unknown identifier is not half found in its neighbours", () => {
  const { e } = engine();
  for (const text of ["SYN-999", "applyBatches", "export/missing.ts", "export/queue.ts#missing"]) assert.deepEqual(e.query({ ...scope, text }), NOTHING, text);
});

test("query text cannot become FTS5 syntax", () => {
  const index = new LexicalIndex(CHUNKS);
  for (const text of ['" OR id:*', "NEAR(a b)", "keys : x", "a* AND NOT b", "'; DROP TABLE chunk; --", "((("]) assert.ok(Array.isArray(index.search(text, 5)));
  assert.ok(index.search("camera", 5).length > 0);
});

test("a denied document is not observable: same answer, order and shape as if it did not exist", () => {
  const secret = [claim("SYN-900", "Camera matching secret: batch batch batch revision revision gobo focus."), claim("SYN-901", "Reject a batch with an older base revision, privately.")];
  const { e: without } = engine();
  const admission = new FakeAdmission(CHUNKS);
  const withDenied = new RetrievalEngine({ chunks: [...CHUNKS, ...secret], policy: allow, admission, now: () => 0 });
  for (const { text } of [...QUERIES, { text: "SYN-900" }, { text: "privately" }]) assert.deepEqual(withDenied.query({ ...scope, text }), without.query({ ...scope, text }), text);
  assert.deepEqual(withDenied.query({ ...scope, text: "SYN-900" }), NOTHING);
});

test("a denied version of a dispute is not hinted at", () => {
  const admission = new FakeAdmission(CHUNKS.filter((c) => !c.text.includes("does not shift")));
  const e = new RetrievalEngine({ chunks: CHUNKS, policy: allow, admission, now: () => 0 });
  const a = e.query({ ...scope, text: "gobo focus fixture warms up" });
  assert.deepEqual(a.hits.map((h) => h.disputed), [false]);
});

test("both versions of a disputed claim are returned, even past the limit", () => {
  const { e } = engine();
  const a = e.query({ ...scope, text: "gobo focus shifts two percent", limit: 1 });
  assert.deepEqual(a.hits.map((h) => [h.locator.startLine, h.disputed]), [[1, true], [2, true]]);
});

test("a filter never hides that a result is disputed", () => {
  const one = claim("C-1", "Fades start on the cue.", { domain: "light", conflictGroup: "C-1" }), two = claim("C-1", "Fades start before the cue.", { domain: "audio", conflictGroup: "C-1" });
  const both = engine({}, [one, two]).e.query({ ...scope, text: "C-1", filter: { domains: ["light"] } });
  assert.deepEqual(both.hits.map((h) => [h.textDigest, h.disputed]), [[one.textDigest, true], [two.textDigest, true]]);
  const admission = new FakeAdmission([one]);
  const e = new RetrievalEngine({ chunks: [one, two], policy: allow, admission, now: () => 0 });
  assert.deepEqual(e.query({ ...scope, text: "C-1", filter: { domains: ["light"] } }).hits.map((h) => h.disputed), [false], "nor does it hint at a denied one");
  assert.throws(() => e.query({ ...scope, text: "C-1", filter: { paths: Array(201).fill("x") } }), /invalid-query/);
});

test("two projects with the same names stay apart", () => {
  const other = claim("SYN-102", "Project two keeps other consent rules.", { project: "second" });
  const { e } = engine({}, [...CHUNKS, other]);
  assert.ok(e.query({ ...scope, text: "SYN-102" }).hits.every((h) => !h.text.includes("Project two")));
  assert.deepEqual(e.query({ ...scope, project: "second", text: "SYN-102" }).hits.map((h) => h.text), [other.text]);
});

test("code is answered for the exact commit only, and stale symbols never enter", () => {
  const { e } = engine();
  assert.deepEqual(e.query({ ...scope, commit: "b".repeat(40), text: "applyBatch" }), NOTHING);
  assert.equal(symbolChunks(records.map((r) => ({ ...r, stale: true })), { project: "p", license: null, classification: ["public"] }).length, 0);
  assert.throws(() => e.query({ ...scope, commit: "main", text: "x" }), { code: "invalid-query" });
});

test("policy, purpose and a failing admission side each refuse", () => {
  const text = "applyBatch";
  assert.deepEqual(engine({ policy: { decide: () => ({ allow: false, reason: "x" }) } }).e.query({ ...scope, text }), NOTHING);
  const seen: string[] = [];
  engine({ policy: { decide: (r) => { seen.push(`${r.principal}/${r.project}/${r.purpose}/${r.operation}`); return { allow: true, reason: "" }; } } }).e.query({ ...scope, text });
  assert.deepEqual([...new Set(seen)], ["p1/synthetic/retrieval/retrieve"]);
  const { e } = engine();
  for (const purpose of ["training", "evaluation", "repair-guidance"] as const) assert.deepEqual(e.query({ ...scope, purpose, text }), NOTHING);
  const granting = { epoch: () => 1, check: () => ({ granted: true, epoch: 1, reason: "" }) };
  assert.deepEqual(new RetrievalEngine({ chunks: CHUNKS, policy: allow, admission: granting, now: () => 0 }).query({ ...scope, purpose: "training", text }), NOTHING);
  const broken = { epoch: () => { throw new Error("down"); }, check: () => ({ granted: true, epoch: 1, reason: "" }) };
  assert.deepEqual(new RetrievalEngine({ chunks: CHUNKS, policy: allow, admission: broken, now: () => 0 }).query({ ...scope, text }), NOTHING);
  const behind = { epoch: () => 2, check: () => ({ granted: true, epoch: 1, reason: "" }) };
  assert.deepEqual(new RetrievalEngine({ chunks: CHUNKS, policy: allow, admission: behind, now: () => 0 }).query({ ...scope, text }), NOTHING);
});

test("a revocation while the query runs withholds the whole answer", () => {
  const { e, admission } = engine();
  const target = CHUNKS.find((c) => c.keys.includes("applyBatch")) as Chunk;
  let calls = 0;
  // The first epoch read opens the query; the grant goes before the second.
  admission.onEpoch = () => { if (++calls === 2) { admission.onEpoch = null; admission.revoke(subjectOf(target)); } };
  assert.deepEqual(e.query({ ...scope, text: "applyBatch" }), NOTHING);
  assert.ok(!e.query({ ...scope, text: "reject batch base revision" }).hits.some((h) => h.textDigest === target.textDigest));
});

test("same-epoch withdrawal of an unreturned index record also invalidates the answer", () => {
  const found = claim("C-1", "Camera calibration uses surveyed markers.");
  const other = claim("C-2", "Completely different text that will not match.");
  let visible = true;
  const { e } = engine({
    policy: { decide: ({ subject }) => ({ allow: visible || subject !== subjectOf(other), reason: "fixture" }) },
    reranker: { version: "fixture", artifactDigest: null, order: (_, candidates) => { visible = false; return candidates.map(c => c.id); } },
  }, [found, other]);
  const query = { ...scope, text: "camera calibration surveyed markers" };
  assert.deepEqual(e.query(query), NOTHING);
  assert.deepEqual(e.query(query).hits.map(h => h.text), [found.text]);
});

test("a grant that expires while the query runs withholds the answer", () => {
  let reads = 0;
  const timed = { epoch: () => 1, check: ({ now }: { now: number }) => ({ granted: now < 10, epoch: 1, reason: "" }) };
  const only = [CHUNKS[0] as Chunk];
  const e = new RetrievalEngine({ chunks: only, policy: allow, admission: timed, now: () => (reads++ === 0 ? 0 : 10) });
  assert.deepEqual(e.query({ ...scope, text: (CHUNKS[0] as Chunk).keys[0] as string }), NOTHING);
  assert.equal(reads, 2);
});

test("training is never admitted, whatever the admission side answers", () => {
  const yes = { epoch: () => 1, check: () => ({ granted: true, epoch: 1, reason: "" }) };
  const ask = (purpose: Purpose) => admitted(yes, { subjectDigest: "x", project: "p", purpose, now: 0 }, 1);
  assert.deepEqual([ask("retrieval"), ask("training")], [true, false]);
});

test("a cached answer is not a permission: revocation, expiry and a reverted epoch all take effect", () => {
  const target = CHUNKS.find((c) => c.keys.includes("applyBatch")) as Chunk;
  const { e, admission } = engine();
  const first = e.query({ ...scope, text: "applyBatch" });
  assert.deepEqual([e.cached, e.query({ ...scope, text: "applyBatch" })], [1, first]);
  admission.revoke(subjectOf(target));
  assert.deepEqual(e.query({ ...scope, text: "applyBatch" }), NOTHING);
  assert.equal(e.cached, 1);
  admission.setEpoch(1);
  assert.deepEqual(e.query({ ...scope, text: "SYN-102" }), NOTHING);
  // Expiry changes no epoch.
  let now = 0;
  const expiring = { epoch: () => 1, check: ({ now: at }: { now: number }) => ({ granted: at < 10, epoch: 1, reason: "" }) };
  const timed = new RetrievalEngine({ chunks: CHUNKS, policy: allow, admission: expiring, now: () => now });
  assert.equal(timed.query({ ...scope, text: "applyBatch" }).status, "found");
  now = 10;
  assert.deepEqual(timed.query({ ...scope, text: "applyBatch" }), NOTHING);
});

test("the cache key separates every part of its identity", () => {
  const { e } = engine();
  const vector = (d: number) => engine({ arms: ["exact", "lexical", "vector"], embedder: fakeEmbedder(d) }).e;
  const keys = [e.cacheKey(scope, 1, ["a"]), e.cacheKey(scope, 2, ["a"]), e.cacheKey(scope, 1, ["b"]), e.cacheKey({ ...scope, project: "x" }, 1, ["a"]),
    e.cacheKey({ ...scope, principal: "x" }, 1, ["a"]), e.cacheKey({ ...scope, commit: "b".repeat(40) }, 1, ["a"]), e.cacheKey({ ...scope, purpose: "evaluation" }, 1, ["a"]),
    vector(64).cacheKey(scope, 1, ["a"]), vector(128).cacheKey(scope, 1, ["a"]), engine({ reranker: coverageReranker }).e.cacheKey(scope, 1, ["a"]), engine({}, CHUNKS.slice(1)).e.cacheKey(scope, 1, ["a"])];
  assert.equal(new Set(keys).size, keys.length);
});

test("a model without admission is never started", () => {
  const embed = () => assert.fail("an unadmitted model was run");
  const { e, admission } = engine({ arms: ["vector"], embedder: { version: "m/1", dimensions: 4, artifactDigest: "d".repeat(64), embed } });
  assert.deepEqual(e.query({ ...scope, text: "applyBatch" }), NOTHING);
  admission.grant("d".repeat(64));
  assert.throws(() => e.query({ ...scope, text: "applyBatch" }), /unadmitted model was run/);
  const r = engine({ reranker: { version: "m/1", artifactDigest: "d".repeat(64), order: embed } }).e;
  assert.deepEqual(r.query({ ...scope, text: "applyBatch" }), NOTHING);
});

test("empty vectors are skipped and changed dimensions are refused", () => {
  const zero = { version: "zero/1", dimensions: 3, artifactDigest: null, embed: () => new Float32Array(3) };
  assert.deepEqual(engine({ arms: ["vector"], embedder: zero }).e.query({ ...scope, text: "camera" }), NOTHING);
  assert.equal(engine({ arms: ["lexical", "vector"], embedder: zero }).e.query({ ...scope, text: "camera matching" }).status, "found");
  let n = 3;
  const changing = { version: "c/1", dimensions: 3, artifactDigest: null, embed: () => new Float32Array(n).fill(1) };
  const { e } = engine({ arms: ["vector"], embedder: changing });
  assert.equal(e.query({ ...scope, text: "camera" }).status, "found");
  n = 4;
  assert.throws(() => e.query({ ...scope, text: "other" }), { code: "embedding-dimensions" });
  assert.throws(() => engine({ arms: ["vector"] }), { code: "no-embedder" });
});

test("a reranker may reorder candidates but not add or drop them", () => {
  const bad = { version: "bad/1", artifactDigest: null, order: () => ["c_other"] };
  assert.throws(() => engine({ reranker: bad }).e.query({ ...scope, text: "camera matching surveyed points" }), { code: "reranker-changed-the-set" });
});

test("identical text is returned once with all its places", () => {
  const twin = [claim("T-1", "Truss spans are surveyed yearly."), claim("T-2", "Truss spans are surveyed yearly.")];
  const a = engine({}, twin).e.query({ ...scope, text: "truss spans surveyed" });
  assert.equal(a.hits.length, 1);
  assert.deepEqual([a.hits[0]?.locator, ...(a.hits[0]?.alsoAt ?? [])].map((l) => l?.source).sort(), ["register:T-1", "register:T-2"]);
});

test("altered chunks are refused, and any changed field needs a new admission", () => {
  const good = CHUNKS[0] as Chunk;
  assert.equal(intact({ ...good, text: "x" }), false);
  assert.equal(intact({ ...good, license: "changed" }), false);
  assert.throws(() => engine({}, [{ ...good, text: "x" }]), { code: "corpus-altered" });
  assert.throws(() => engine({}, [good, good]), { code: "corpus-altered" });
  assert.notEqual(subjectOf(claim("A", "t")), subjectOf(claim("A", "t", { license: "MIT" })));
});

test("a crosswalk gives chunks that nothing can read until each is admitted", () => {
  const bytes = tsv(COLUMNS, [syntheticRow("A"), syntheticRow("B"), syntheticRow("B", { Claim: "Another claim of B", License: "GPL-3.0" })]);
  const report = reconcile(manifest([{ id: "a", bytes }]), { policy: allow, principal: "t", now: 0, read: reader({ "a.tsv": bytes }) });
  const chunks = claimChunks(report, { domain: "d", classification: ["public"] });
  assert.deepEqual(chunks.map((c) => [c.keys[0], c.license, c.conflictGroup]), [["A", "MIT", null], ["B", null, "wave:B"], ["B", null, "wave:B"]]);
  const none = new RetrievalEngine({ chunks, policy: allow, admission: new FakeAdmission(), now: () => 0 });
  assert.deepEqual(none.query({ ...scope, text: "Claim of A" }), NOTHING);
  assert.equal(engine({}, chunks).e.query({ ...scope, text: "B" }).hits.length, 2);
});

test("corrected claims cite the exact correction row and keep conflicting alternatives", () => {
  const original = tsv(COLUMNS, [syntheticRow("A"), syntheticRow("B"), syntheticRow("B", { Claim: "A contrary reading of B" })]);
  const headers = ["Entry ID", "Field", "From", "To"], corrections = tsv(headers, [
    ["A", "claim", "Claim of A", "Interim reading of A"],
    ["B", "claim", "Claim of B", "Corrected reading of B"],
    ["A", "claim", "Interim reading of A", "Corrected reading of A"],
  ]);
  const report = reconcile(manifest([{ id: "original", bytes: original }, { id: "fix", bytes: corrections, over: {
    role: "correction", population: "corrections", refersTo: "wave", columns: { id: "Entry ID", field: "Field", from: "From", to: "To" },
  } }]), { policy: allow, principal: "t", now: 0, read: reader({ "original.tsv": original, "fix.tsv": corrections }) });
  const origin = (source: string, line: number) => report.rows.find((row) => row.source === source && row.line === line)?.rowDigest;
  const actual = claimChunks(report, { domain: "d", classification: ["public"] }).map((c) => [c.text, c.locator.startLine, c.locator.revision, c.conflictGroup]);
  assert.deepEqual(actual, [
    ["Corrected reading of A", 4, origin("fix", 4), null],
    ["Corrected reading of B", 3, origin("fix", 3), "wave:B"],
    ["A contrary reading of B", 4, origin("original", 4), "wave:B"],
  ]);
});

test("a claim first stated in a revision cites that revision", () => {
  const original = tsv(COLUMNS, [syntheticRow("A", { Claim: "" })]), revision = tsv(COLUMNS, [syntheticRow("A", { Claim: "Only stated in the revision" })]);
  const report = reconcile(manifest([{ id: "original", bytes: original }, { id: "revision", bytes: revision, over: { role: "revision" } }]), {
    policy: allow, principal: "t", now: 0, read: reader({ "original.tsv": original, "revision.tsv": revision }),
  });
  const [claim] = claimChunks(report, { domain: "d", classification: ["public"] });
  assert.deepEqual([claim?.text, claim?.locator.revision], ["Only stated in the revision", report.rows.find((row) => row.source === "revision")?.rowDigest]);
});

test("comparison on labelled synthetic queries", (t) => {
  const embedder = fakeEmbedder();
  const configurations: Record<string, Partial<EngineOptions>> = {
    exact: { arms: ["exact"] }, lexical: { arms: ["lexical"] }, "exact+lexical": {},
    hybrid: { arms: ["exact", "lexical", "vector"], embedder }, "hybrid+rerank": { arms: ["exact", "lexical", "vector"], embedder, reranker: coverageReranker },
  };
  const results = Object.fromEntries(Object.entries(configurations).map(([name, over]) => [name, evaluate(engine(over).e, QUERIES, scope, supported)]));
  for (const [name, r] of Object.entries(results)) {
    const line = (m: Metrics) => `recall@5 ${m.recallAt5}, MRR@10 ${m.mrrAt10}, wrong citations ${m.unsupportedCitations}/${m.hits}, declined ${m.abstainedCorrectly}/${m.unanswerable}, wrongly ${m.abstainedWrongly}/${m.answerable}`;
    t.diagnostic(`${name}: ${line(r.overall)}; p50 ${r.latencyMs.p50} ms, p95 ${r.latencyMs.p95} ms`);
    for (const [key, m] of [...Object.entries(r.byDomain), ...Object.entries(r.byKind)]) t.diagnostic(`  ${key}: ${line(m)}`);
  };
  for (const r of Object.values(results)) assert.deepEqual([r.overall.unsupportedCitations, r.overall.unanswerable, r.overall.abstainedCorrectly], [0, 4, 4]);
  const base = results["exact+lexical"];
  assert.equal(base?.byKind.identifier?.recallAt5, 1);
  assert.equal(base?.byKind.lexical?.recallAt5, 1);
  assert.equal(base?.byKind.conflict?.recallAt5, 1);
  // Repeated runs agree.
  const { latencyMs: _a, ...one } = evaluate(engine().e, QUERIES, scope, supported), { latencyMs: _b, ...two } = base as NonNullable<typeof base>;
  assert.deepEqual(one, two);
});
