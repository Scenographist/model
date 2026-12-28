import assert from "node:assert/strict";
import { test } from "node:test";
import { type SectionRecord, sectionChunks, subjectOf, symbolChunks } from "../../src/retrieval/corpus.ts";
import { type Arm, RetrievalEngine } from "../../src/retrieval/engine.ts";
import { allow, FakeAdmission, SHA } from "./fixtures.ts";

const section = (path: string, title: string, text: string, startLine = 1): SectionRecord => ({ path, title, text, startLine, endLine: startLine + text.split("\n").length - 1, blob: "b".repeat(40), commit: SHA });
const SECTIONS = [
  section("docs/billing.md", "Billing > Refunds", "## Refunds\nCredits return when a render fails."),
  section(".github/workflows/ci.yml", "jobs > deploy", "  deploy:\n    timeout-minutes: 20\n    needs: tests"),
  section("README.md", "", "Start here."),
];
const scope = { project: "synthetic", license: null, classification: ["public" as const] };
const CHUNKS = [...sectionChunks(SECTIONS, scope), ...symbolChunks([{ symbol: "refund", kind: "function", signature: "refund()", path: "worker/billing.ts", startLine: 1, endLine: 1, blob: "c".repeat(40), commit: SHA, text: "export const refund = () => credits.back(); // when a render fails, credits return", stale: false }], { ...scope, context: true })];
const query = { principal: "p1", project: "synthetic", purpose: "retrieval" as const, commit: SHA, text: "Do credits return when a render fails?" };
const open = (arms: readonly Arm[], admission = new FakeAdmission(CHUNKS)) => new RetrievalEngine({ chunks: CHUNKS, arms, policy: allow, admission, now: () => 0, minimumSupport: 0 });

for (const arms of [["exact", "lexical"], ["exact", "code"], ["exact", "lexical", "code"]] as const) test(`a section is found only by asking for sections: ${arms.join(" and ")}`, () => {
  const engine = open(arms), sources = (filter?: { kind?: "section" | "symbol"; paths?: string[] }) => engine.query({ ...query, ...(filter ? { filter } : {}) }).hits.map((h) => h.locator.source);
  assert.deepEqual(sources(), ["worker/billing.ts"]);
  assert.deepEqual(sources({ kind: "symbol" }), ["worker/billing.ts"]);
  assert.equal(sources({ kind: "section" })[0], "docs/billing.md");
  assert.ok(!sources({ kind: "section" }).includes("worker/billing.ts"));
  // Naming its folder, or its exact path, is not asking for that kind.
  assert.deepEqual(sources({ paths: ["docs/"] }), []);
  assert.deepEqual(engine.query({ ...query, text: "docs/billing.md" }).hits.filter((h) => h.kind === "section"), []);
});

test("sections change nothing about how code is ranked", () => {
  const without = new RetrievalEngine({ chunks: CHUNKS.filter((c) => c.kind === "symbol"), arms: ["exact", "code"], policy: allow, admission: new FakeAdmission(CHUNKS), now: () => 0 });
  const together = new RetrievalEngine({ chunks: CHUNKS, arms: ["exact", "code"], policy: allow, admission: new FakeAdmission(CHUNKS), now: () => 0 });
  assert.deepEqual(together.query(query), without.query(query));
});

test("a section says that it is one, where it stands and at which commit", () => {
  const [hit] = open(["exact", "code"]).query({ ...query, filter: { kind: "section" } }).hits;
  assert.equal(hit?.kind, "section");
  assert.deepEqual(hit?.locator, { source: "docs/billing.md", startLine: 1, endLine: 2, revision: "b".repeat(40) });
  assert.equal(hit?.version, SHA);
  assert.deepEqual(open(["exact", "code"]).query({ ...query, commit: "d".repeat(40), filter: { kind: "section" } }).hits, []);
});

test("a withdrawn section is gone at once, also from the cache", () => {
  const admission = new FakeAdmission(CHUNKS), engine = open(["exact", "code"], admission), ask = () => engine.query({ ...query, filter: { kind: "section" } }).hits.map((h) => h.locator.source);
  assert.ok(ask().includes("docs/billing.md"));
  admission.revoke(subjectOf(CHUNKS[0]!));
  assert.ok(!ask().includes("docs/billing.md"));
});

test("the top of a file finds its sections and is never returned", () => {
  const first = (about: string) => {
    const deep = sectionChunks(["docs/a.md", "docs/b.md", "docs/c.md"].map((path) => ({ ...section(path, "Limits", `At most two hours, see ${path}.`, 40), header: path === about ? "# Volcano tours" : "# Boat trips" })), scope);
    const { hits } = new RetrievalEngine({ chunks: deep, arms: ["exact", "code"], policy: allow, admission: new FakeAdmission(deep), now: () => 0, minimumSupport: 0 }).query({ ...query, text: "How many hours does a volcano tour take at most?", filter: { kind: "section" } });
    assert.ok(!JSON.stringify(hits).includes("Volcano"));
    return hits[0]?.locator.source;
  };
  for (const path of ["docs/a.md", "docs/b.md", "docs/c.md"]) assert.equal(first(path), path);
});
