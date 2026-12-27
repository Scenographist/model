import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { canonicalJson } from "../../src/research/canonical.ts";
import type { Projection } from "../../src/research/projection.ts";
import { embedRequest, readEmbedding, type EmbedAsk } from "../../src/retrieval/embedding.ts";

// Written by ml/tests/retrieval/test_capability.py, which computes these vectors.
const file = JSON.parse(readFileSync(new URL("../../contracts/native-compute/capabilities/retrieval-embed.cases.v1.json", import.meta.url), "utf8")) as { projection: string; identity: string; answers: { request: string; reply: string; buffers: Record<string, string> }[] };
const projection = JSON.parse(file.projection) as Projection;
const code = (want: string) => (e: unknown) => (e as { code?: string }).code === want;
const bytes = (b: Record<string, string>) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, new Uint8Array(Buffer.from(v, "hex"))]));
const ask = (over: Partial<EmbedAsk> = {}): EmbedAsk => ({ project: "synthetic", epoch: 4, dtype: "float32", projection, question: "Prüfstück lamp", ...over });
const ASKS = [ask(), ask({ dtype: "float16", question: null }), ask({ projection: null, question: "🎭" })];

test("both sides write the same request and read the same answer", () => {
  const got = file.answers.map((a, i) => {
    const request = embedRequest(ASKS[i]!);
    assert.equal(request.text, a.request);
    assert.equal(request.buffers["projection"] ? Buffer.from(request.buffers["projection"]).toString() : undefined, ASKS[i]!.projection ? file.projection : undefined);
    return readEmbedding(ASKS[i]!, file.identity, a.reply, bytes(a.buffers));
  });
  assert.deepEqual(got.map((g) => [g.vectors.size, g.question !== null, g.identity.evidence]), [[3, true, "computed"], [3, false, "computed"], [0, false, "computed"]]);
  const [full, half] = got as [typeof got[0], typeof got[0]];
  for (const [subject, v] of full.vectors) assert.ok(v.every((x, i) => Math.abs(x - half.vectors.get(subject)![i]!) < 1e-3), "float16 holds the same vector");
  const score = [...full.vectors.values()].map((v) => v.reduce((s, x, i) => s + x * full.question![i]!, 0)), best = score.indexOf(Math.max(...score));
  assert.match(projection.items[best]!.text, /Prüfstück/);
});

test("an answer that is not exactly what was asked for is refused whole", () => {
  const { reply, buffers } = file.answers[0]!, value = JSON.parse(reply) as Record<string, any>;
  const read = (change: (v: Record<string, any>, b: Record<string, Uint8Array>) => void, asked = ask(), identity = file.identity) => { const v = structuredClone(value), b = bytes(buffers); change(v, b); return () => readEmbedding(asked, identity, canonicalJson(v), b); };
  assert.doesNotThrow(read(() => {}));
  const cases: [string, () => unknown][] = [
    ["embed-reply-scope", read((v) => { v["project"] = "other"; })], ["embed-reply-scope", read((v) => { v["epoch"] = 3; })], ["embed-reply-scope", read(() => {}, ask({ dtype: "float16" }))],
    ["embedding-of-another-model", read((v) => { v["identity"].revision = "2"; })], ["embedding-of-another-model", read(() => {}, ask(), "a".repeat(64))],
    ["embed-reply-scope", read((v) => { v["records"].subjects.reverse(); })], ["embed-reply-scope", read((v) => { v["records"].subjects[0] = "a".repeat(64); })], ["embed-reply-scope", read((v) => { v["records"].subjects[1] = v["records"].subjects[0]; })],
    ["embed-reply-scope", read((v, b) => { v["records"].subjects.pop(); b["vectors"] = b["vectors"]!.slice(0, 2 * 64 * 4); })], ["embed-reply-scope", read((v) => { v["records"].projection = "a".repeat(64); })], ["embed-reply-scope", read((v) => { v["records"].reused = 9; })],
    ["embedding-shape", read((_, b) => { b["vectors"] = b["vectors"]!.slice(4); })], ["embedding-shape", read((_, b) => { b["question"] = new Uint8Array(0); })],
    ["embedding-not-normal", read((_, b) => { new DataView(b["vectors"]!.buffer).setFloat32(0, NaN, true); })], ["embedding-not-normal", read((_, b) => { b["question"]!.fill(0); })], ["embedding-not-normal", read((_, b) => { new DataView(b["vectors"]!.buffer).setFloat32(8, Infinity, true); })],
    ["embed-reply", read((v) => { v["records"] = null; })], ["embed-reply", read((v) => { v["note"] = "x"; })], ["embed-reply", read((_, b) => { delete b["question"]; })], ["embed-reply", read(() => {}, ask({ question: null }))],
    ["embed-reply", () => readEmbedding(ask(), file.identity, "{", {})],
  ];
  cases.forEach(([want, act], i) => assert.throws(act, code(want), `case ${i}: ${want}`));
});

test("only text that was cleared for vectors is sent", () => {
  assert.throws(() => embedRequest(ask({ projection: { ...projection, use: "cite" } })), code("projection-of-another-scope"));
  assert.throws(() => embedRequest(ask({ epoch: 5 })), code("projection-of-another-scope"));
  assert.throws(() => embedRequest(ask({ project: "other" })), code("projection-of-another-scope"));
  assert.throws(() => embedRequest(ask({ projection: null, question: null })), code("nothing-to-embed"));
  assert.throws(() => embedRequest(ask({ question: "a".repeat(4001) })), code("embed-request"));
});
