import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { MemoryCacheFile } from "../../src/memory/cache-file.ts";
import { MemoryReader, type Candidate } from "../../src/memory/reader.ts";
import { ESTABLISHES, evidenceProblems, recordId, type MemoryRecord } from "../../src/memory/records.ts";
import { AFTER, BEFORE, FILE, FakeAuthority, ask, hex, negative, repair, sha } from "./fixtures.ts";

const allow = { decide: () => ({ allow: true, reason: "test" }) };
const setup = (records: readonly MemoryRecord[], holdout: string[] = []) => {
  const authority = new FakeAuthority(records), clock = { now: 0 };
  const options = { authority, policy: allow, now: () => clock.now, holdout: new Set(holdout) };
  return { authority, clock, options, reader: new MemoryReader(options, records) };
};
const NOTHING = { status: "insufficient-evidence" };
const summaries = (list: readonly Candidate[] | undefined) => (list ?? []).map((c) => c.summary).sort();

test("a complete chain is recalled with every link, for review only", () => {
  const { reader } = setup([repair()]);
  const found = reader.recall(ask());
  assert.equal(found.status, "found");
  assert.deepEqual(found.status === "found" && found.candidates, [{ id: recordId(repair()), kind: "repair", summary: repair().summary, establishes: ESTABLISHES.repair, statement: null, component: "scene/batch", testedSha: AFTER, rollbackSha: BEFORE, epoch: 1, use: "review-only",
    evidence: { baseline: hex("r1"), fixed: hex("r2"), reproduction: hex("r3"), review: hex("r4"), admission: "adm-1", generation: hex("g1") } }]);
});

test("nothing on the reader can apply a change", () => {
  const names = Object.getOwnPropertyNames(MemoryReader.prototype);
  assert.deepEqual(names.sort(), ["add", "constructor", "epoch", "notes", "recall", "records", "standing"]);
  assert.doesNotMatch(JSON.stringify(setup([repair()]).reader.recall(ask())), /patch|diff/);
});

const run = (over: object) => ({ ...repair().fixed as object, ...over }) as MemoryRecord["fixed"];
const base = (over: object) => ({ ...repair().baseline as object, ...over }) as MemoryRecord["baseline"];
const again = (over: object) => ({ ...repair().reproduction as object, ...over }) as MemoryRecord["reproduction"];
const incomplete: [string, Partial<MemoryRecord>, string[]][] = [
  ["flaky pass", { fixed: run({ attempts: ["fail", "pass"] }) }, ["flaky-result"]],
  ["flaky baseline", { baseline: base({ attempts: ["pass", "fail"] }) }, ["flaky-baseline"]],
  ["missing failing run", { baseline: null }, ["no-failing-baseline", "reproduction-of-another-change"]],
  ["baseline passed", { baseline: base({ attempts: ["pass"] }) }, ["baseline-did-not-fail"]],
  ["no run after the change", { fixed: null }, ["no-run-after-the-change"]],
  ["still failing", { fixed: run({ attempts: ["fail"] }) }, ["result-contradicts-kind"]],
  ["failing assertion dropped", { fixed: run({ assertions: ["a2"] }) }, ["assertion-dropped"]],
  ["mixed commit", { fixed: run({ sha: sha("else") }) }, ["mixed-commits"]],
  ["another change reproduced", { reproduction: again({ resultSha: sha("else") }) }, ["reproduction-of-another-change"]],
  ["reproduction failed", { reproduction: again({ outcome: "fail" }) }, ["not-reproduced"]],
  ["reproduction not isolated", { reproduction: again({ isolated: false }) }, ["reproduction-not-isolated"]],
  ["no reproduction", { reproduction: null }, ["no-independent-reproduction"]],
  ["model output alone", { origin: "model", reproduction: null, review: null }, ["model-output-only", "no-review"]],
  ["author reviewed", { review: { by: "agent-one", decision: "approve", receipt: hex("r4") } }, ["not-independent"]],
  ["author reproduced", { reproduction: again({ by: "agent-one" }) }, ["not-independent"]],
  ["one checker twice", { reproduction: again({ by: "reviewer-one" }) }, ["not-independent"]],
  ["patch by the reviewer", { patch: { digest: hex("patch"), author: "reviewer-one" } }, ["not-independent"]],
  ["rejected", { review: { by: "reviewer-one", decision: "reject", receipt: hex("r4") } }, ["review-rejected"]],
  ["no rollback", { rollbackSha: null }, ["no-rollback"]],
  ["no files", { applies: [] }, ["malformed"]],
];
for (const [name, over, codes] of incomplete) test(`stays a note: ${name}`, () => {
  const record = repair(over);
  assert.deepEqual(evidenceProblems(record), codes);
  const { reader } = setup([record]);
  assert.deepEqual(reader.recall(ask()), NOTHING);
  assert.deepEqual(reader.notes().map((n) => n.problems), [codes]);
});

test("other kinds carry their own evidence", () => {
  const plain = { fingerprint: null, patch: null, baseline: null, rollbackSha: null };
  const seen = again({ startSha: AFTER });
  const good = [repair({ ...plain, kind: "test", reproduction: seen }), repair({ ...plain, kind: "decision", fixed: null, reproduction: null, origin: "person", producer: "designer-one" }),
    repair({ ...plain, kind: "dependency", fixed: null, reproduction: seen }), repair({ ...plain, kind: "limitation", fixed: null, reproduction: seen })];
  for (const r of good) assert.deepEqual(evidenceProblems(r), [], r.kind);
  assert.deepEqual(evidenceProblems(repair({ ...plain, kind: "test", fixed: run({ attempts: ["pass", "fail"] }), reproduction: seen })), ["no-stable-pass"]);
  assert.deepEqual(evidenceProblems(repair({ ...plain, kind: "decision", fixed: null, reproduction: null, origin: "model" })), ["model-output-only"]);
  assert.deepEqual(evidenceProblems(repair({ ...plain, kind: "limitation", fixed: null, reproduction: null })), ["no-independent-reproduction"]);
});

test("each part of the authority is needed at the time of the query", () => {
  const cases: [string, (a: FakeAuthority) => void][] = [
    ["no admission", (a) => { a.state = { ...a.state, admissions: {} }; }],
    ["pending", (a) => { (a.state.admissions["adm-1"] as { state: string }).state = "pending-review"; }],
    ["another subject", (a) => { (a.state.admissions["adm-1"] as { subject: string }).subject = "m_other"; }],
    ["another commit", (a) => { (a.state.admissions["adm-1"] as { testedSha: string }).testedSha = BEFORE; }],
    ["forged reviewer", (a) => { a.state = { ...a.state, reviewers: ["someone-else"] }; }],
    ["admission signed by another reviewer", (a) => { (a.state.admissions["adm-1"] as { reviewer: string }).reviewer = "reviewer-two"; a.state = { ...a.state, reviewers: ["reviewer-one", "reviewer-two"] }; }],
    ["no generation", (a) => { a.state = { ...a.state, generation: null }; }],
    ["generation of an old epoch", (a) => { a.state = { ...a.state, epoch: 2 }; }],
    ["not in the generation", (a) => { (a.state.generation as unknown as { admissions: string[] }).admissions = []; }],
    ["kill switch", (a) => { a.state = { ...a.state, killSwitchEngaged: true }; }],
    ["kill switch unknown", (a) => { a.state = { ...a.state, killSwitchEngaged: undefined as unknown as boolean }; }],
    ["authority down", (a) => { a.snapshot = () => { throw new Error("down"); }; }],
  ];
  for (const [name, change] of cases) {
    const { reader, authority } = setup([repair()]);
    assert.equal(reader.recall(ask()).status, "found");
    change(authority);
    assert.deepEqual(reader.recall(ask()), NOTHING, name);
  }
});

test("admission and generation expire without an epoch change", () => {
  const { reader, clock, authority } = setup([repair()]);
  // The package outlives this one approval in it.
  (authority.state.generation as { expiresAt: number }).expiresAt = 5_000;
  clock.now = 999;
  assert.equal(reader.recall(ask()).status, "found");
  clock.now = 1_000;
  assert.deepEqual(reader.recall(ask()), NOTHING);
  clock.now = 500;
  (authority.state.generation as { expiresAt: number }).expiresAt = 400;
  assert.deepEqual(reader.recall(ask()), NOTHING);
});

test("purpose, project, policy and scope are checked", () => {
  const { reader, options } = setup([repair()]);
  assert.deepEqual(reader.recall(ask({ purpose: "evaluation" })), NOTHING);
  assert.deepEqual(reader.recall(ask({ purpose: "training" as never })), NOTHING);
  assert.deepEqual(reader.recall(ask({ project: "other" })), NOTHING);
  const { fingerprint: _f, ...open } = ask();
  assert.deepEqual(reader.recall(open), NOTHING);
  assert.equal(reader.recall({ ...open, component: "scene/batch" }).status, "found");
  assert.deepEqual(reader.recall({ ...open, component: "scene/batch", kinds: ["decision"] }), NOTHING);
  assert.deepEqual(new MemoryReader({ ...options, policy: { decide: () => ({ allow: false, reason: "" }) } }, [repair()]).recall(ask()), NOTHING);
});

test("a changed or removed file makes the finding inapplicable", () => {
  const { reader } = setup([repair()]);
  assert.deepEqual(reader.recall(ask({ blobs: { [FILE.path]: sha("new") } })), NOTHING);
  assert.deepEqual(reader.recall(ask({ blobs: {} })), NOTHING);
});

test("revocation takes effect on the next query and cannot be rolled back", () => {
  const { reader, authority } = setup([repair(), negative()]);
  assert.equal(reader.recall(ask()).status, "found");
  const before = authority.snapshot();
  authority.revoke("adm-1");
  const after = reader.recall(ask());
  assert.deepEqual(after.status === "found" && [summaries(after.candidates), summaries(after.failedApproaches)], [[], ["Retrying does not help."]]);
  // The older authority state comes back, for example from a backup.
  authority.state = before;
  assert.deepEqual(reader.recall(ask()), NOTHING);
});

test("revocation cascades to everything that rests on the record", () => {
  const root = repair(), child = repair({ summary: "child", patch: { digest: hex("p3"), author: "agent-one" }, admissionId: "adm-3", derivedFrom: [recordId(root)] });
  const leaf = repair({ summary: "leaf", patch: { digest: hex("p4"), author: "agent-one" }, admissionId: "adm-4", derivedFrom: [recordId(child)] });
  const other = repair({ summary: "other", patch: { digest: hex("p5"), author: "agent-one" }, admissionId: "adm-5" });
  const { reader, authority } = setup([root, child, leaf, other]);
  const first = reader.recall(ask());
  assert.equal(first.status === "found" && first.candidates.length, 4);
  authority.revoke("adm-1");
  const then = reader.recall(ask());
  assert.deepEqual(then.status === "found" && summaries(then.candidates), ["other"]);
});

test("a revocation while the query runs withholds the answer", () => {
  const { reader, authority } = setup([repair(), negative()]);
  let reads = 0;
  const real = authority.snapshot.bind(authority);
  authority.snapshot = () => { if (++reads === 2) authority.revoke("adm-2"); return real(); };
  assert.deepEqual(reader.recall(ask()), NOTHING);
});

test("a repair replaces an older one only while it is itself usable", () => {
  const old = repair(), next = repair({ summary: "better", patch: { digest: hex("p2"), author: "agent-one" }, admissionId: "adm-9", supersedes: recordId(old) });
  const { reader, authority } = setup([old, next]);
  const shown = () => { const r = reader.recall(ask()); return r.status === "found" ? summaries(r.candidates) : []; };
  assert.deepEqual(shown(), ["better"]);
  authority.revoke("adm-9");
  assert.deepEqual(shown(), [old.summary]);
  authority.revoke("adm-1");
  assert.deepEqual(shown(), []);
  // A record about something else cannot silence it.
  const stranger = setup([old, repair({ ...next, component: "light/beam" })]);
  const r = stranger.reader.recall(ask());
  assert.deepEqual(r.status === "found" && summaries(r.candidates), ["better", old.summary].sort());
});

test("the same patch recorded as working and as failing is shown as disputed, never as an answer", () => {
  const against = negative({ patch: repair().patch, summary: "It did not hold." });
  const r = setup([repair(), against]).reader.recall(ask());
  assert.deepEqual(r.status === "found" && [r.candidates.length, r.failedApproaches.length, summaries(r.disputed)], [0, 0, [repair().summary, "It did not hold."].sort()]);
  // Asking for one kind does not hide the other side's objection.
  const one = setup([repair(), against]).reader.recall(ask({ kinds: ["repair"] }));
  assert.deepEqual(one.status === "found" && [one.candidates.length, one.disputed.length], [0, 1]);
});

test("nothing learned from a sealed task is recalled, including tasks sealed later", () => {
  assert.deepEqual(setup([repair()], ["task-1"]).reader.notes()[0]?.problems, ["holdout-lineage"]);
  const { reader, options } = setup([repair()]);
  assert.equal(reader.recall(ask()).status, "found");
  options.holdout.add("task-1");
  assert.deepEqual(reader.recall(ask()), NOTHING);
});

function cache(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "sceno-memory-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "cache"));
  const file = join(root, "cache", "memory.json"), mark = join(root, "mark.json");
  return { root, file, mark, open: () => new MemoryCacheFile(join(root, "cache"), mark) };
}

test("a restart keeps the evidence and the observed epoch, and asks for authority again", (t) => {
  const c = cache(t), { reader, authority, options } = setup([repair(), negative()]);
  const old = authority.snapshot();
  authority.revoke("adm-2");
  reader.recall(ask());
  c.open().save(reader.records(), reader.epoch);
  assert.doesNotMatch(readFileSync(c.file, "utf8"), /granted|approved/);
  const { records, epoch } = c.open().load();
  const restarted = new MemoryReader(options, records, epoch);
  const r = restarted.recall(ask());
  assert.deepEqual(r.status === "found" && [r.candidates.length, r.failedApproaches.length], [1, 0]);
  authority.state = old;
  assert.deepEqual(new MemoryReader(options, records, epoch).recall(ask()), NOTHING);
});

test("an older copy of the cache is refused even though it is intact", (t) => {
  const c = cache(t);
  c.open().save([repair()], 1);
  copyFileSync(c.file, join(c.root, "backup"));
  c.open().save([negative()], 2);
  copyFileSync(join(c.root, "backup"), c.file);
  assert.throws(() => c.open().load(), { code: "cache-not-the-latest" });
  assert.throws(() => c.open().save([repair()], 3), { code: "cache-not-the-latest" });
});

test("an interrupted save or restore leaves one accepted state", (t) => {
  const c = cache(t), stop = (at: string) => (step: string) => { if (step === at) throw new Error("crash"); };
  assert.throws(() => c.open().save([repair()], 1, stop("announced")), /crash/);
  assert.throws(() => c.open().load(), { code: "cache-invalid" });
  c.open().save([repair()], 1);
  assert.throws(() => c.open().save([negative()], 2, stop("announced")), /crash/);
  assert.deepEqual([c.open().load().records[0]?.kind, c.open().load().epoch], ["repair", 2]);
  assert.throws(() => c.open().save([negative()], 3, stop("replaced")), /crash/);
  assert.equal(c.open().load().records[0]?.kind, "negative");
  c.open().save([repair()], 3);
  assert.equal(c.open().load().records[0]?.kind, "repair");
  assert.throws(() => c.open().save([repair()], 2), { code: "epoch-regressed" });
});

test("a damaged, missing or misplaced cache is refused", (t) => {
  const c = cache(t);
  assert.throws(() => c.open().load(), { code: "checkpoint-invalid" });
  c.open().save([repair()], 1);
  const bytes = readFileSync(c.file, "utf8");
  writeFileSync(c.file, bytes.replace("Compare", "Ignore"));
  assert.throws(() => c.open().load(), { code: "cache-not-the-latest" });
  writeFileSync(c.file, "{");
  assert.throws(() => c.open().load(), { code: "cache-invalid" });
  rmSync(c.file);
  assert.throws(() => c.open().load(), { code: "cache-invalid" });
  assert.throws(() => c.open().save([repair()], 2), { code: "cache-invalid" });
  assert.throws(() => new MemoryCacheFile(join(c.root, "cache"), join(c.root, "cache", "mark.json")), { code: "checkpoint-inside-cache" });
});

test("policy is asked about each record, and one refusal hides only that record", () => {
  const one = repair(), two = repair({ summary: "Another way to repair it.", patch: { digest: hex("patch-9"), author: "agent-one" }, admissionId: "adm-9" }), asked: string[] = [];
  const reader = new MemoryReader({ authority: new FakeAuthority([one, two]), now: () => 0, holdout: new Set(), policy: { decide: (r) => { asked.push(r.subject); return { allow: r.subject !== recordId(two).slice(2), reason: "test" }; } } }, [one, two]);
  const found = reader.recall(ask());
  assert.deepEqual(found.status === "found" && found.candidates.map((c) => c.id), [recordId(one)]);
  assert.deepEqual([...new Set(asked)].sort(), [one, two].map((r) => recordId(r).slice(2)).sort());
});

test("a note whose sources may not be used any more is not recalled, also when that changes during the recall", () => {
  const record = repair(), id = recordId(record), live = new Set([id]), { options } = setup([record]);
  const reader = new MemoryReader({ ...options, origin: (project, x) => project === record.project && live.has(x) }, [record]);
  assert.equal(reader.recall(ask()).status, "found");
  let decided = 0;
  const late = new MemoryReader({ ...options, origin: () => decided++ === 0 }, [record]);
  assert.deepEqual([late.recall(ask()), decided], [NOTHING, 2]);
  // A withdrawn source and an origin that nobody wrote down look the same.
  live.clear();
  assert.deepEqual([reader.recall(ask()), reader.standing(ask())?.map((x) => [x.usable, x.reasons])], [NOTHING, [[false, ["source-withdrawn"]]]]);
  assert.deepEqual(new MemoryReader({ ...options, origin: () => { throw new Error("no answer"); } }, [record]).recall(ask()), NOTHING);
  for (const ambiguous of [undefined, null, "allowed"]) {
    const pending = new MemoryReader({ ...options, origin: () => ambiguous as unknown as boolean }, [record]);
    assert.deepEqual(pending.recall(ask()), NOTHING);
    assert.deepEqual(pending.records(), []);
  }
});
