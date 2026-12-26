// Facts, bugs, refuted explanations, wrong documents and reviewed pull requests.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type AuthoritySnapshot, type MemoryQuery, MemoryReader, type ReaderOptions, type Recall } from "../../src/memory/reader.ts";
import { ESTABLISHES, evidenceProblems, KINDS, type MemoryRecord, recordId } from "../../src/memory/records.ts";
import { quotesFrom } from "../../src/memory/source.ts";
import { AFTER, BEFORE, ask, FakeAuthority, FILE, hex, repair, sha } from "./fixtures.ts";

const LINES = ["export function applyBatch() {", "  if (batch.base !== scene.revision) throw new Stale();", "}"], DOC = { path: "docs/scene.md", blob: sha("doc") };
const TEXTS: Record<string, readonly string[]> = { [FILE.path]: LINES, [DOC.path]: ["# Scene", "A stale batch is merged."] };
const source: NonNullable<ReaderOptions["source"]> = ({ path, blob, startLine, endLine }) => ([FILE.blob, DOC.blob].includes(blob) ? TEXTS[path]?.slice(startLine - 1, endLine).join("\n") ?? null : null);
const seen = { by: "verifier-one", startSha: AFTER, resultSha: AFTER, isolated: true, outcome: "pass" as const, receipt: hex("read") };
const failing = { sha: AFTER, attempts: ["fail"] as const, assertions: ["a1"], receipt: hex("run") };
const plain = { patch: null, baseline: null, fixed: null, fingerprint: null, rollbackSha: null, observedAt: 100, reproduction: seen };
const TOPIC = "scene/batch.ts#applyBatch/stale-batch";
const quote = { path: FILE.path, startLine: 2, endLine: 2, text: LINES[1] as string };

const fact = (over: Partial<MemoryRecord> = {}) => repair({ ...plain, kind: "fact", summary: "A stale batch is refused.", statement: { topic: TOPIC, value: "refused", quotes: [quote] }, admissionId: "adm-fact", ...over });
const bug = (over: Partial<MemoryRecord> = {}) => repair({ ...plain, kind: "bug", summary: "Undo loses the name.", fingerprint: hex("failure"), baseline: failing, reproduction: { ...seen, outcome: "fail" }, admissionId: "adm-bug", ...over });
const hypothesis = (over: Partial<MemoryRecord> = {}) => repair({ ...plain, kind: "hypothesis", summary: "It is not the cache.", fingerprint: hex("failure"), baseline: { ...failing, sha: BEFORE }, fixed: failing, reproduction: { ...seen, startSha: BEFORE, outcome: "fail" }, statement: { topic: "undo/cause", value: "stale cache", quotes: [] }, admissionId: "adm-hyp", ...over });
const wrong = (over: Partial<MemoryRecord> = {}) => repair({ ...plain, kind: "document", summary: "The page is out of date.", applies: [DOC], statement: { topic: TOPIC, value: "merged", quotes: [{ path: DOC.path, startLine: 2, endLine: 2, text: "A stale batch is merged." }] }, derivedFrom: [recordId(fact())], admissionId: "adm-doc", ...over });
const pull = (over: Partial<MemoryRecord> = {}) => repair({ ...plain, kind: "pull-request", summary: "Adds undo.", fixed: { ...failing, attempts: ["pass"] }, pullRequest: { number: 7, headSha: AFTER }, admissionId: "adm-pr", ...over });

const blobs = { [FILE.path]: FILE.blob, [DOC.path]: DOC.blob };
function memory(records: readonly MemoryRecord[], over: Partial<ReaderOptions> = {}) {
  const authority = new FakeAuthority(records);
  const reader = new MemoryReader({ authority, policy: { decide: () => ({ allow: true, reason: "test" }) }, now: () => 500, holdout: new Set(), source, ...over }, records);
  return { authority, reader, recall: (q: Partial<MemoryQuery> = {}) => { const { fingerprint: _, ...all } = ask({ blobs, component: "scene/batch", ...q }); return reader.recall(all); } };
}
const found = (r: Recall) => (r.status === "found" ? r : { candidates: [], failedApproaches: [], wrongDocuments: [], disputed: [] });
const reasons = (m: ReturnType<typeof memory>, r: MemoryRecord) => m.reader.standing(ask({ blobs }))?.find((x) => x.id === recordId(r))?.reasons;

test("each new kind is recalled in its place, with what its evidence shows", () => {
  const all = [fact(), bug(), hypothesis(), wrong(), pull()];
  const r = memory(all).recall();
  assert.ok(r.status === "found");
  assert.deepEqual(r.candidates.map((c) => c.kind).sort(), ["bug", "fact", "pull-request"]);
  assert.deepEqual(r.failedApproaches.map((c) => c.kind), ["hypothesis"]);
  assert.deepEqual(r.wrongDocuments.map((c) => c.statement?.value), ["merged"]);
  assert.deepEqual(r.disputed, []);
  for (const c of [...r.candidates, ...r.failedApproaches]) assert.equal(c.establishes, ESTABLISHES[c.kind]);
  for (const k of KINDS) assert.match(ESTABLISHES[k], /\.$/);
});

test("each kind needs its own evidence", () => {
  const cases: [string, MemoryRecord][] = [
    ["nothing-quoted", fact({ statement: { topic: TOPIC, value: "refused", quotes: [] } })],
    ["quote-outside-its-files", fact({ statement: { topic: TOPIC, value: "refused", quotes: [{ ...quote, path: "other.ts" }] } })],
    ["no-independent-reproduction", fact({ reproduction: null })],
    ["model-output-only", fact({ origin: "model", reproduction: null })],
    ["no-review", fact({ review: null })],
    ["no-date", fact({ observedAt: undefined as never })],
    ["malformed-statement", fact({ statement: { topic: "no spaces allowed", value: "x", quotes: [quote] } })],
    ["no-statement", hypothesis({ statement: undefined as never })],
    ["no-failing-baseline", bug({ baseline: null })],
    ["flaky-baseline", bug({ baseline: { ...failing, attempts: ["pass", "fail"] } })],
    ["not-reproduced", bug({ reproduction: seen })],
    ["not-refuted", hypothesis({ fixed: { ...failing, attempts: ["pass"] } })],
    ["nothing-was-tried", hypothesis({ baseline: null })],
    ["nothing-was-tried", hypothesis({ baseline: { ...failing, sha: BEFORE, assertions: ["another"] } })],
    ["no-fact-against-it", wrong({ derivedFrom: [] })],
    ["no-pull-request", pull({ pullRequest: { number: 7, headSha: sha("other head") } })],
    ["no-stable-pass", pull({ fixed: { ...failing, attempts: ["pass", "fail"] } })],
  ];
  for (const [code, r] of cases) assert.ok(evidenceProblems(r).includes(code), `${code}: ${evidenceProblems(r)}`);
  for (const r of [fact(), bug(), hypothesis(), wrong(), pull()]) assert.deepEqual(evidenceProblems(r), [], r.kind);
});

test("a passing test does not make a sentence about the code a fact", () => {
  // Written by a model, with green runs and a reviewer, and no line of code that says so.
  const claimed = fact({ origin: "model", fixed: { ...failing, attempts: ["pass", "pass"] }, statement: { topic: TOPIC, value: "retried", quotes: [{ ...quote, text: "  retry(batch);" }] } });
  const m = memory([claimed]);
  assert.deepEqual(m.recall(), { status: "insufficient-evidence" });
  assert.deepEqual(m.reader.notes().map((n) => n.problems), [["quote-not-in-source"]]);
});

test("a quote that nobody can check leaves a note, and so does a reader that fails", () => {
  for (const [code, other] of [["quotes-not-checked", undefined], ["quote-not-in-source", () => null], ["quote-not-in-source", () => { throw new Error("no such commit"); }]] as const) {
    const m = memory([fact()], { source: other as never });
    assert.deepEqual(m.recall(), { status: "insufficient-evidence" });
    assert.deepEqual(m.reader.notes()[0]?.problems, [code]);
  }
});

test("statements that cannot both hold are shown as disputed and never as answers", () => {
  const other = fact({ statement: { topic: TOPIC, value: "merged", quotes: [quote] }, admissionId: "adm-other" });
  const r = memory([fact(), other]).recall({ topic: TOPIC });
  assert.ok(r.status === "found");
  assert.deepEqual([r.candidates.length, r.disputed.length], [0, 2]);
  // Also with a decision, and with an explanation that was tried and refuted.
  const decided = repair({ ...plain, kind: "decision", origin: "person", reproduction: null, statement: { topic: TOPIC, value: "merged", quotes: [] }, admissionId: "adm-dec" });
  assert.equal(found(memory([fact(), decided]).recall()).disputed.length, 2);
  const cause = fact({ statement: { topic: "undo/cause", value: "stale cache", quotes: [quote] }, admissionId: "adm-cause" });
  assert.equal(found(memory([cause, hypothesis()]).recall()).disputed.length, 2);
  // The same statement twice is agreement, and a replaced one no longer speaks.
  const again = fact({ producer: "agent-two", admissionId: "adm-again" }), newer = fact({ statement: other.statement as never, supersedes: recordId(fact()), admissionId: "adm-new" });
  assert.equal(found(memory([fact(), again]).recall()).candidates.length, 2);
  assert.deepEqual(found(memory([fact(), newer]).recall()).candidates.map((c) => c.statement?.value), ["merged"]);
});

test("evidence ages out, one kind sooner than another, and a date in the future counts for nothing", () => {
  let now = 500;
  const m = memory([bug(), pull()], { now: () => now, maxAgeMs: { bug: 200, "pull-request": 700 } });
  assert.deepEqual(reasons(m, bug()), ["evidence-too-old"]);
  const kinds = () => { const r = m.recall(); return r.status === "found" ? r.candidates.map((c) => c.kind) : []; };
  assert.deepEqual(kinds(), ["pull-request"]);
  now = 299;
  assert.deepEqual(kinds().sort(), ["bug", "pull-request"]);
  now = 99;
  assert.deepEqual(kinds(), []);
});

test("a wrong document stays wrong only while the fact against it holds", () => {
  const m = memory([fact(), wrong()]);
  assert.equal(found(m.recall({ topic: TOPIC })).wrongDocuments.length, 1);
  // The code changed: neither the fact nor what rests on it is known any more.
  assert.deepEqual(m.recall({ blobs: { ...blobs, [FILE.path]: sha("changed") } }), { status: "insufficient-evidence" });
  m.authority.revoke("adm-fact");
  assert.deepEqual(reasons(m, wrong()), ["rests-on-an-unusable-record"]);
  // A fact about something else, or one that agrees with the document, is no reason.
  for (const statement of [{ topic: "another/topic", value: "refused", quotes: [quote] }, { topic: TOPIC, value: "merged", quotes: [quote] }]) {
    const f = fact({ statement }), d = wrong({ derivedFrom: [recordId(f)] });
    assert.deepEqual(reasons(memory([f, d]), d), ["no-fact-against-it"]);
  }
});

test("whoever keeps the memory sees why a record is out, and nobody sees a record they may not read", () => {
  const m = memory([fact(), bug()], { policy: { decide: (r: { subject: string }) => ({ allow: r.subject !== recordId(bug()).slice(2), reason: "test" }) } as never });
  assert.deepEqual(m.reader.standing(ask({ blobs }))?.map((s) => [s.kind, s.usable, s.reasons]), [["fact", true, []]]);
  assert.deepEqual(m.reader.standing(ask({ blobs: {} }))?.map((s) => s.reasons), [["file-not-checked"]]);
  const s = m.authority.state as AuthoritySnapshot;
  m.authority.state = { ...s, killSwitchEngaged: true };
  assert.equal(m.reader.standing(ask({ blobs })), null);
  assert.equal(m.reader.standing({ ...ask(), purpose: "training" as never }), null);
});

test("quotes are read from Git, at that commit and blob only", () => {
  const read = quotesFrom({ commit: AFTER, entry: (p) => (p === FILE.path ? FILE : undefined), text: () => LINES.join("\r\n") });
  const at = { sha: AFTER, ...FILE, startLine: 2, endLine: 2 };
  assert.equal(read(at), LINES[1]);
  for (const other of [{ sha: sha("x") }, { blob: sha("x") }, { path: "x.ts" }, { endLine: 9 }]) assert.equal(read({ ...at, ...other }), null);
});

test("only a fact, a document, a refuted explanation or a person's decision may state anything", () => {
  const statement = { topic: TOPIC, value: "retried forever", quotes: [] }, over = { patch: null, baseline: null, fingerprint: null, rollbackSha: null, reproduction: seen, statement, origin: "model" as const };
  for (const kind of ["test", "limitation", "dependency", "decision", "pull-request", "bug", "repair", "negative"] as const)
    assert.ok(evidenceProblems(repair({ ...over, kind })).includes("statement-not-allowed"), kind);
  assert.deepEqual(evidenceProblems(repair({ ...plain, kind: "decision", origin: "person", statement })), []);
});

test("what a caller does to an answer changes nothing in the memory", () => {
  const m = memory([fact()]), one = found(m.recall()).candidates[0]?.statement as unknown as { value: string; quotes: { text: string }[] };
  one.value = "merged";
  (one.quotes[0] as { text: string }).text = "forged";
  assert.deepEqual(found(m.recall()).candidates[0]?.statement, fact().statement);
});

test("a document is no longer wrong when the fact against it was replaced or is disputed", () => {
  const agrees = { topic: TOPIC, value: "merged ", quotes: [quote] };
  const newer = memory([fact(), wrong(), fact({ statement: agrees, supersedes: recordId(fact()), admissionId: "adm-new" })]);
  assert.deepEqual([found(newer.recall()).wrongDocuments, reasons(newer, wrong())], [[], ["no-fact-against-it"]]);
  const split = memory([fact(), wrong(), fact({ statement: agrees, admissionId: "adm-new" })]);
  assert.deepEqual([found(split.recall()).wrongDocuments, found(split.recall()).disputed.length], [[], 2]);
});

test("a remark replaces no statement, and what rests on a disputed fact is disputed", () => {
  const other = fact({ statement: { topic: TOPIC, value: "merged", quotes: [quote] }, admissionId: "adm-other" });
  const remark = repair({ ...plain, kind: "limitation", supersedes: recordId(fact()), admissionId: "adm-remark" }), built = repair({ derivedFrom: [recordId(fact())], admissionId: "adm-built" });
  const r = found(memory([fact(), other, remark, built]).recall());
  assert.deepEqual([r.disputed.map((c) => c.kind).sort(), r.candidates.map((c) => c.kind)], [["fact", "fact", "repair"], ["limitation"]]);
});

test("one limit of age leaves the others in place", () => {
  const m = memory([fact()], { now: () => 1e12, maxAgeMs: { bug: 1, fact: undefined } as never }), state = m.authority.state;
  m.authority.state = { ...state, generation: state.generation && { ...state.generation, expiresAt: 1e13 } };
  assert.ok(reasons(m, fact())?.includes("evidence-too-old"));
});

test("a record that rests on a hidden one is not mentioned either", () => {
  const m = memory([fact(), wrong()], { policy: { decide: (r: { subject: string }) => ({ allow: r.subject !== recordId(fact()).slice(2), reason: "test" }) } as never });
  assert.deepEqual(m.reader.standing(ask({ blobs })), []);
});

test("case and small signs make another value", () => {
  for (const [a, b] of [["10 mW", "10 MW"], ["5²", "52"], ["userId", "userid"]] as const) {
    const say = (value: string, admissionId: string) => fact({ statement: { topic: TOPIC, value, quotes: [quote] }, admissionId });
    assert.equal(found(memory([say(a, "adm-a"), say(b, "adm-b")]).recall()).disputed.length, 2, a);
  }
});

test("only a fact, a decision or its own refutation replaces a statement", () => {
  const other = fact({ statement: { topic: TOPIC, value: "merged", quotes: [quote] }, admissionId: "adm-other" }), supersedes = recordId(other);
  for (const r of [wrong({ supersedes }), hypothesis({ supersedes, statement: { topic: TOPIC, value: "ignored", quotes: [] } })])
    assert.deepEqual(found(memory([fact(), other, r]).recall()).disputed.map((c) => c.kind).filter((k) => k === "fact"), ["fact", "fact"], r.kind);
  const refuted = found(memory([fact(), other, hypothesis({ supersedes, statement: { topic: TOPIC, value: "merged", quotes: [] } })]).recall());
  assert.deepEqual([refuted.candidates.map((c) => c.statement?.value), refuted.disputed], [["refused"], []]);
});

test("what rests on a fact that a newer one overturned is no plain answer", () => {
  const newer = fact({ statement: { topic: TOPIC, value: "merged", quotes: [quote] }, supersedes: recordId(fact()), admissionId: "adm-new" }), built = repair({ derivedFrom: [recordId(fact())], admissionId: "adm-built" });
  const r = found(memory([fact(), newer, built]).recall());
  assert.deepEqual([r.candidates.map((c) => c.kind), r.disputed.map((c) => c.kind)], [["fact"], ["repair"]]);
});

test("a refutation that aged out still speaks against a fact that is no newer", () => {
  const day = 86_400_000, stale = { topic: TOPIC, value: "refused", quotes: [] };
  const at = (now: number, observedAt: number) => {
    const m = memory([fact({ observedAt }), hypothesis({ observedAt: day, statement: stale })], { now: () => now * day }), { state } = m.authority;
    m.authority.state = { ...state, admissions: Object.fromEntries(Object.entries(state.admissions).map(([k, a]) => [k, { ...a, expiresAt: 1e13 }])), generation: state.generation && { ...state.generation, expiresAt: 1e13 } };
    const r = found(m.recall()); return [r.candidates.length, r.disputed.length];
  };
  assert.deepEqual([at(50, day), at(120, day), at(120, 100 * day)], [[0, 2], [0, 1], [1, 0]]);
});

test("a fact is disputed too when the other one rests on a file that was not passed in", () => {
  const elsewhere = fact({ applies: [DOC], statement: { topic: TOPIC, value: "merged", quotes: [{ path: DOC.path, startLine: 2, endLine: 2, text: "A stale batch is merged." }] }, admissionId: "adm-other" });
  const m = memory([fact(), elsewhere]), only = { [FILE.path]: FILE.blob };
  assert.deepEqual([found(m.recall()).disputed.length, found(m.recall({ blobs: only })).disputed.length, found(m.recall({ blobs: only })).candidates], [2, 1, []]);
  // A file that did change takes its fact out for good.
  assert.equal(found(m.recall({ blobs: { ...only, [DOC.path]: sha("changed") } })).candidates.length, 1);
});

test("nothing is listed for training", () => { assert.equal(memory([fact()]).reader.standing(ask({ blobs, purpose: "training" as never })), null); });

test("a refutation keeps speaking when what it rests on, or its admission, falls silent", () => {
  const cause = bug({ applies: [DOC] }), against = hypothesis({ statement: { topic: TOPIC, value: "refused", quotes: [] }, derivedFrom: [recordId(cause)] });
  const m = memory([fact(), cause, against]), only = { [FILE.path]: FILE.blob }, state = m.authority.state;
  const facts = (r: Recall) => [found(r).candidates.filter((c) => c.kind === "fact").length, found(r).disputed.filter((c) => c.kind === "fact").length];
  assert.deepEqual([facts(m.recall()), facts(m.recall({ blobs: only }))], [[0, 1], [0, 1]]);
  const of = (id: string, over: object) => ({ ...state, admissions: { ...state.admissions, [id]: { ...state.admissions[id], ...over } } }) as AuthoritySnapshot;
  m.authority.state = of("adm-hyp", { expiresAt: 400 });
  assert.deepEqual(facts(m.recall()), [0, 1]);
  // Somebody took it back: then it says nothing any more.
  m.authority.state = of("adm-hyp", { state: "revoked" });
  assert.deepEqual(facts(m.recall()), [1, 0]);
});

test("a patch that also failed stays disputed when a file of the failure was not passed in", () => {
  const failed = repair({ kind: "negative", rollbackSha: null, fixed: { ...(repair().fixed as NonNullable<MemoryRecord["fixed"]>), attempts: ["fail", "fail"] }, reproduction: { ...(repair().reproduction as NonNullable<MemoryRecord["reproduction"]>), outcome: "fail" }, applies: [FILE, DOC], admissionId: "adm-neg" });
  assert.deepEqual(evidenceProblems(failed), []);
  const m = memory([repair(), failed]), count = (r: Recall) => [found(r).candidates.length, found(r).disputed.length];
  assert.deepEqual([count(m.recall()), count(m.recall({ blobs: { [FILE.path]: FILE.blob } }))], [[0, 2], [0, 1]]);
});
