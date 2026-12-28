import assert from "node:assert/strict";
import { test } from "node:test";
import { documentsFrom } from "../../src/assistant/index.ts";
import type { SourceSpan } from "../../src/index/index.ts";
import { Refusal } from "../../src/product/index.ts";
import { sectionChunks } from "../../src/retrieval/corpus.ts";
import { type Answer, type Query, RetrievalEngine } from "../../src/retrieval/engine.ts";
import { allow, FakeAdmission, SHA } from "../retrieval/fixtures.ts";

const TEXT = "## Refunds\nCredits return when a render fails.", BLOB = "b".repeat(40), scope = { principal: "p1", project: "synthetic" };
const CHUNKS = sectionChunks([{ path: "docs/billing.md", title: "Refunds", text: TEXT, startLine: 4, endLine: 5, blob: BLOB, commit: SHA }], { project: "synthetic", license: null, classification: ["public"] });
const engine = () => new RetrievalEngine({ chunks: CHUNKS, arms: ["exact", "code"], policy: allow, admission: new FakeAdmission(CHUNKS), now: () => 0, minimumSupport: 0 });
const index = (text = TEXT, commit = SHA) => ({ commit, resolveSpan: (s: SourceSpan) => { if (s.blob !== BLOB) throw new Refusal("blob-mismatch", "other"); return text; } });
const QUESTION = "Do credits return when a render fails?";

test("a page is quoted with its lines and commit", () => {
  assert.deepEqual(documentsFrom(engine(), index(), scope)(QUESTION), [{ text: TEXT, source: `docs/billing.md:4-5@${SHA}` }]);
});

test("nothing comes back when the lines say something else, the question asks for live state, or the hits are weak", () => {
  assert.deepEqual(documentsFrom(engine(), index("changed"), scope)(QUESTION), []);
  assert.deepEqual(documentsFrom(engine(), index(TEXT, "d".repeat(40)), scope)(QUESTION), []);
  assert.deepEqual(documentsFrom(engine(), index(), { ...scope, project: "another" })(QUESTION), []);
  for (const q of ["", "How many credits did we refund last week?", "Which PayPal webhook of Klarna pays credits in volcano tours?"]) assert.deepEqual(documentsFrom(engine(), index(), scope)(q), [], q);
  const [hit] = engine().query({ ...scope, purpose: "retrieval", commit: SHA, text: QUESTION, filter: { kind: "section" } }).hits;
  const answering = (change: object): { query(q: Query): Answer } => ({ query: () => ({ status: "found", support: "sufficient", hits: [{ ...hit!, ...change }] }) });
  assert.equal(documentsFrom(answering({}), index(), scope)(QUESTION).length, 1);
  for (const change of [{ kind: "symbol" }, { version: "d".repeat(40) }, { locator: { ...hit!.locator, revision: "e".repeat(40) } }, { locator: { ...hit!.locator, startLine: null } }]) assert.deepEqual(documentsFrom(answering(change), index(), scope)(QUESTION), []);
});
