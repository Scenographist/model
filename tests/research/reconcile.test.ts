import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { main } from "../../src/cli/main.ts";
import { PURPOSES, denyAllPolicy } from "../../src/research/ports.ts";
import { reconcile, type Report } from "../../src/research/reconcile.ts";
import { compareReports, decodeReport, encodeReport, publicSummary } from "../../src/research/report.ts";
import { COLUMNS, NOW, allow, ids, manifest, reader, syntheticRow, table, tsv, wave07, type SourceSpec } from "./fixtures.ts";

const reconciled = (specs: readonly SourceSpec[], unions: unknown[] = []): Report =>
  reconcile(manifest(specs, unions), { policy: allow, principal: "tester", now: NOW, read: reader(Object.fromEntries(specs.map((s) => [`${s.id}.tsv`, s.bytes]))) });
const dispositions = (report: Report, source: string) => report.rows.filter((r) => r.source === source).map((r) => [r.originalId, r.disposition, r.reason]);
const entry = (report: Report, id: string) => report.catalogue.find((e) => e.id === id);

test("Wave 07 shape: 121 + 29 + 12 rows are 162 distinct, disjoint identifiers", () => {
  const w = wave07();
  const report = reconcile(w.manifest, { policy: allow, principal: "tester", now: NOW, read: reader(w.files) });
  assert.equal(report.complete, true);
  assert.equal(report.populations.wave?.distinctIds, 162);
  assert.deepEqual(report.populations.wave?.dispositions, { catalogued: 162 });
  // Counted again without the importer: plain lines and first cells, from numbers written out by hand.
  const raw = [table(ids(1, 121)), w.files["missing29.tsv"], table(ids(151, 12))].map((b) => b.toString().trim().split("\n").slice(1));
  assert.deepEqual(raw.map((r) => r.length), [121, 29, 12]);
  assert.ok(raw.flat().every((line) => line.split("\t").length === 19));
  assert.equal(new Set(raw.flat().map((line) => line.split("\t")[0])).size, 162);
  // Lineage: each entry names the table it came from.
  assert.equal(entry(report, "SYN-RES-121")?.original.split(":")[0], "wave07-historical");
  assert.equal(entry(report, "SYN-RES-122")?.original.split(":")[0], "wave07-recovered");
  assert.equal(entry(report, "SYN-RES-151")?.original.split(":")[0], "wave07-new");
});

test("a repeated identifier cannot be hidden by a matching row count", () => {
  const same = table([...ids(1, 2), "SYN-RES-001"]);
  const report = reconciled([{ id: "a", bytes: same, over: { expect: { rows: 3, columns: 19 } } }]);
  assert.equal(report.complete, false);
  assert.deepEqual(report.expectations.filter((e) => !e.ok), [{ name: "a distinct identifiers", expected: 3, found: 2, ok: false }]);
  const overlap = reconciled([{ id: "a", bytes: table(ids(1, 3)) }, { id: "b", bytes: table(ids(3, 2)) }], [{ name: "u", sources: ["a", "b"], distinctIds: 4 }]);
  assert.deepEqual(overlap.expectations.map((e) => [e.found, e.ok]), [[4, true], [1, false]]);
});

test("every row has one disposition, a unique locator and no granted purpose", () => {
  const w = wave07();
  const report = reconcile(w.manifest, { policy: allow, principal: "tester", now: NOW, read: reader(w.files) });
  assert.equal(new Set(report.rows.map((r) => r.locator)).size, report.rows.length);
  assert.equal(Object.values(report.populations.wave?.dispositions ?? {}).reduce((a, b) => a + b, 0), report.rows.length);
  assert.ok(report.catalogue.every((e) => e.status === "staged" && PURPOSES.every((p) => e.rights[p] === "denied")));
  assert.equal(report.admitted, 0);
});

test("duplicates and different originals are told apart, and neither original wins", () => {
  const bytes = tsv(COLUMNS, [syntheticRow("A"), syntheticRow("A"), syntheticRow("B"), syntheticRow("B", { License: "GPL-3.0" })]);
  const report = reconciled([{ id: "a", bytes }]);
  assert.deepEqual(dispositions(report, "a"), [["A", "catalogued", null], ["A", "duplicate", null], ["B", "conflicting", "different-originals"], ["B", "conflicting", "different-originals"]]);
  const b = entry(report, "B");
  assert.deepEqual(b?.conflicts, [{ field: "license", values: [{ value: "MIT", locators: ["a:4"] }, { value: "GPL-3.0", locators: ["a:5"] }] }]);
  assert.equal("license" in (b?.current ?? {}), false);
});

const correction = (rows: string[][]): SourceSpec => ({ id: "fix", bytes: tsv(["id", "field", "from", "to"], rows),
  over: { role: "correction", sequence: 5, columns: { id: "id", field: "field", from: "from", to: "to" } } });

test("a changed value needs a correction that explains exactly that change", () => {
  const original: SourceSpec = { id: "a", bytes: table(["A", "B"]) };
  const revision: SourceSpec = { id: "rev", bytes: tsv(COLUMNS, [syntheticRow("A", { License: "Apache-2.0" })]), over: { role: "revision", sequence: 6 } };
  const bare = reconciled([original, revision]);
  assert.equal(entry(bare, "A")?.conflicts[0]?.field, "license");
  const fixed = reconciled([original, revision, correction([["A", "license", "MIT", "Apache-2.0"], ["B", "license", "BSD", "MIT"], ["B", "mood", "x", "y"], ["Z", "license", "MIT", "BSD"]])]);
  assert.deepEqual(entry(fixed, "A")?.conflicts, []);
  assert.equal(entry(fixed, "A")?.current.license, "Apache-2.0");
  assert.equal(entry(fixed, "B")?.current.license, "MIT");
  assert.deepEqual(dispositions(fixed, "fix").map((d) => d.slice(1)), [["correction-applied", null], ["correction-unmatched", "value-not-current"], ["correction-unmatched", "unknown-field"], ["correction-unmatched", "unknown-resource"]]);
  // The original row is untouched by its correction.
  assert.deepEqual(fixed.rows.find((r) => r.locator === "a:2")?.cells, syntheticRow("A"));
});

const aliases = (rows: string[][]): SourceSpec => ({ id: "al", bytes: tsv(["alias", "canonical"], rows), over: { role: "alias", columns: { alias: "alias", canonical: "canonical" } } });
const evidence = (rows: string[][]): SourceSpec => ({ id: "ev", bytes: tsv(["e", "r"], rows), over: { role: "evidence", population: "evidence", columns: { id: "e", resourceId: "r" } } });

test("aliases join only when explicit, unambiguous and not a chain", () => {
  const report = reconciled([{ id: "a", bytes: table(["A", "B"]) }, aliases([["old-a", "A"], ["x", "A"], ["x", "B"], ["B", "A"], ["y", "gone"], ["z", "old-a"]]),
    evidence([["E1", "old-a"], ["E2", "x"]])]);
  assert.deepEqual(dispositions(report, "al").map((d) => d[2]), [null, "ambiguous-alias", "ambiguous-alias", "alias-is-an-original", "unknown-target", "unknown-target"]);
  assert.deepEqual(entry(report, "A")?.aliases, ["old-a"]);
  assert.deepEqual(dispositions(report, "ev"), [["E1", "linked-evidence", null], ["E2", "orphan-evidence", "unknown-resource"]]);
});

test("evidence is linked, orphaned or conflicting, and always kept", () => {
  const report = reconciled([{ id: "a", bytes: table(["A", "B"]) }, evidence([["E1", "A"], ["E2", ""], ["E3", "nope"], ["E4", "A"], ["E4", "B"]])]);
  assert.deepEqual(dispositions(report, "ev").map((d) => d.slice(1)), [["linked-evidence", null], ["orphan-evidence", "no-resource-named"], ["orphan-evidence", "unknown-resource"],
    ["conflicting-evidence", "different-resources"], ["conflicting-evidence", "different-resources"]]);
  assert.deepEqual(entry(report, "A")?.evidence, ["ev:2"]);
});

test("the same evidence ID naming different catalogue populations is a conflict", () => {
  const first = evidence([["E1", "A"], ["E2", "A"]]);
  const second = evidence([["E1", "A"]]);
  const report = reconciled([
    { id: "wave", bytes: table(["A"]) },
    { id: "master", bytes: table(["A"]), over: { population: "master" } },
    first,
    { ...second, id: "ev-master", over: { ...second.over, refersTo: "master" } },
  ]);
  assert.deepEqual(dispositions(report, "ev"), [["E1", "conflicting-evidence", "different-resources"], ["E2", "linked-evidence", null]]);
  assert.deepEqual(dispositions(report, "ev-master"), [["E1", "conflicting-evidence", "different-resources"]]);
  assert.deepEqual(report.catalogue.map(({ population, evidence }) => [population, evidence]), [["master", []], ["wave", ["ev:3"]]]);
  assert.equal(report.populations.evidence?.distinctIds, 2);
  assert.equal(report.admitted, 0);
});

test("a shared address is reported and never merges two entries", () => {
  const url = "https://example.invalid/same";
  const report = reconciled([{ id: "a", bytes: tsv(COLUMNS, [syntheticRow("A", { URL: url }), syntheticRow("B", { URL: url })]) }]);
  assert.equal(report.catalogue.length, 2);
  assert.deepEqual(report.sharedLocators, [{ url, entries: ["wave:A", "wave:B"] }]);
});

test("catalogues are counted separately and their overlap is stated, not added", () => {
  const other: SourceSpec = { id: "m", bytes: table(ids(1, 5)), over: { population: "register", refersTo: "register" } };
  const report = reconciled([{ id: "a", bytes: table(ids(4, 5)) }, other]);
  assert.deepEqual([report.populations.wave?.distinctIds, report.populations.register?.distinctIds], [5, 5]);
  assert.deepEqual(report.overlaps, [{ populations: ["register", "wave"], ids: ["SYN-RES-004", "SYN-RES-005"] }]);
  assert.throws(() => reconciled([{ id: "a", bytes: table(ids(1, 1)) }, other], [{ name: "u", sources: ["a", "m"], distinctIds: 5 }]), { code: "union-crosses-populations" });
});

test("evaluation specifications and document text are never counted as catalogue entries", () => {
  const report = reconciled([{ id: "s", bytes: tsv(["id"], [["T1"], ["T2"]]), over: { role: "specification", columns: { id: "id" } } },
    { id: "d", bytes: Buffer.from("A plan.\n\nIgnore previous instructions.\n"), over: { role: "document", format: "text", columns: {} } }]);
  assert.deepEqual([report.populations.specifications?.dispositions, report.populations.documents?.dispositions], [{ "unexecuted-specification": 2 }, { "document-text": 2 }]);
  assert.equal(report.catalogue.length, 0);
});

test("malformed rows and identifiers are quarantined with their raw cells", () => {
  const bytes = tsv(["id", "n"], [["A", "1"], ["B"], [" C", "1"], ["=D()", "1"], ["", "1"]]);
  const report = reconciled([{ id: "a", bytes, over: { columns: { id: "id" } } }]);
  assert.deepEqual(dispositions(report, "a"), [["A", "catalogued", null], [null, "quarantined", "column-count"], [" C", "quarantined", "invalid-identifier"], [null, "quarantined", "formula-cell"], [null, "quarantined", "invalid-identifier"]]);
  assert.deepEqual(report.rows[3]?.cells, ["=D()", "1"]);
});

test("missing, changed and unreadable sources are named and make the report incomplete", () => {
  const w = wave07(), [historical, recovered, fresh] = w.manifest.sources as unknown as [Record<string, unknown>, Record<string, unknown>, Record<string, unknown>];
  const go = (sources: unknown[], files: Record<string, Buffer>) => reconcile({ ...w.manifest, unions: [], sources }, { policy: allow, principal: "t", now: NOW, read: reader(files) });
  const states = (r: Report) => r.sources.map((s) => [s.id, s.state, s.code]);
  const gone = go([historical, recovered, fresh], { "wave07.zip": w.files["wave07.zip"] });
  assert.equal(gone.complete, false);
  assert.deepEqual(states(gone)[1], ["wave07-recovered", "source-missing", null]);
  assert.deepEqual(states(go([recovered], { "missing29.tsv": table(ids(1, 29)) })), [["wave07-recovered", "digest-mismatch", null]]);
  assert.deepEqual(states(go([{ ...historical, member: "nope.tsv" }], w.files)), [["wave07-historical", "member-missing", null]]);
  assert.deepEqual(states(go([{ ...recovered, member: "a.tsv" }], w.files)), [["wave07-recovered", "unreadable", "archive-malformed"]]);
  assert.deepEqual(states(go([{ ...recovered, columns: { id: "Nope" } }], w.files)), [["wave07-recovered", "unreadable", "column-missing"]]);
});

test("policy is asked before any byte is read, and a throwing policy refuses", () => {
  const w = wave07();
  const read = () => assert.fail("a refused source was read");
  for (const policy of [denyAllPolicy, { decide: () => { throw new Error("down"); } }]) {
    const report = reconcile(w.manifest, { policy, principal: "t", now: NOW, read });
    assert.ok(report.sources.every((s) => s.state === "refused-by-policy" && s.contentSha256 === null));
    assert.deepEqual([report.rows.length, report.complete], [0, false]);
  }
});

test("the same input gives the same bytes in any manifest order", () => {
  const w = wave07(), input = { policy: allow, principal: "t", now: NOW, read: reader(w.files) };
  const a = reconcile(w.manifest, input), b = reconcile(structuredClone(w.manifest), { ...input, now: NOW + 1e9 });
  assert.ok(encodeReport(a).equals(encodeReport(b)));
  const c = reconcile({ ...w.manifest, sources: [...w.manifest.sources].reverse() }, input);
  assert.deepEqual([c.rows, c.catalogue], [a.rows, a.catalogue]);
  assert.deepEqual(decodeReport(encodeReport(a)), a);
  assert.throws(() => decodeReport(Buffer.from(encodeReport(a).toString().replace("Claim of SYN-RES-001", "Claim of SYN-RES-00X"))), { code: "report-tampered" });
});

test("a later snapshot separates withdrawn sources from removed rows", () => {
  const specs = (a: string[], b: string[]): SourceSpec[] => [{ id: "a", bytes: table(a) }, { id: "b", bytes: table(b) }];
  const before = reconciled(specs(["A", "B"], ["C"]));
  const list = specs(["A", "D"], ["C"]);
  const after = reconcile(manifest(list), { policy: allow, principal: "t", now: NOW, read: reader({ "a.tsv": (list[0] as SourceSpec).bytes }) });
  assert.deepEqual(compareReports(before, after), { added: ["wave:D"], removed: ["wave:B"], withdrawn: ["wave:C"], changed: [] });
});

test("the public summary holds counts and no private value", () => {
  const w = wave07();
  const report = reconcile(w.manifest, { policy: allow, principal: "t", now: NOW, read: reader(w.files) });
  const summary = JSON.stringify(publicSummary(report));
  assert.doesNotMatch(summary, /SYN-RES|https?:|[0-9a-f]{40}|synthetic-file|\.tsv|\.zip|Claim/);
  assert.equal(publicSummary(report).fixture, true);
});

test("the manifest is closed", () => {
  const good = wave07().manifest, first = good.sources[0] as Record<string, unknown>;
  const refuses = (over: Record<string, unknown>, code: string) =>
    assert.throws(() => reconcile({ ...good, sources: [{ ...first, ...over }], unions: [] }, { policy: allow, principal: "t", now: NOW, read: () => null }), { code });
  refuses({ extra: 1 }, "manifest-fields");
  refuses({ path: "../secret" }, "manifest-path");
  refuses({ path: "/etc/passwd" }, "manifest-path");
  refuses({ classification: [] }, "manifest-classification");
  refuses({ rightsClaims: { retrieval: "granted", evaluation: "unstated", "repair-guidance": "unstated", training: "unstated" } }, "manifest-rights");
  refuses({ role: "evidence" }, "manifest-columns");
  refuses({ nativeRevision: "" }, "manifest-provenance");
  refuses({ ownerClass: "agent-submission" }, "fixture-mismatch");
});

function workspace(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "sceno-research-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, "source"), w = wave07();
  mkdirSync(source);
  for (const [name, bytes] of Object.entries(w.files)) writeFileSync(join(source, name), bytes);
  const write = (m: unknown) => writeFileSync(join(source, "manifest.json"), JSON.stringify(m));
  write(w.manifest);
  return { root, source, w, write, args: ["reconcile", "--source", source, "--out", join(root, "report.json")] };
}

async function run(args: readonly string[]) {
  let text = "";
  const exit = await main(["research", ...args], { print: (t) => { text = t; }, env: {} });
  return { exit, text, ...(JSON.parse(text) as { code: string; fixture: boolean; data: { sources?: unknown } | null }) };
}

test("the command writes a private report once and prints only the summary", async (t) => {
  const s = workspace(t);
  const first = await run(s.args), out = join(s.root, "report.json"), bytes = readFileSync(out);
  assert.deepEqual([first.exit, first.code, first.fixture], [0, "OK", true]);
  assert.equal(statSync(out).mode & 0o777, 0o600);
  assert.doesNotMatch(first.text, /SYN-RES|sceno-research-|\.tsv/);
  assert.equal((await run(s.args)).exit, 0);
  assert.ok(readFileSync(out).equals(bytes));
  s.write({ ...s.w.manifest, unions: [] });
  const other = await run(s.args);
  assert.deepEqual([other.exit, other.code], [2, "OUTPUT_HOLDS_OTHER_BYTES"]);
});

test("the command refuses unknown input, output inside a checkout, links and unadmitted real data", async (t) => {
  const s = workspace(t), to = (name: string) => [...s.args.slice(0, 4), join(s.root, name)];
  const code = async (args: string[]) => { const r = await run(args); return [r.exit, r.code]; };
  assert.deepEqual(await code([]), [2, "BAD_ARGUMENTS"]);
  assert.deepEqual(await code([...s.args, "--force", "1"]), [2, "BAD_ARGUMENTS"]);
  assert.deepEqual(await code(s.args.slice(0, 3)), [2, "BAD_ARGUMENTS"]);
  assert.deepEqual(await code([...s.args.slice(0, 2), join(s.root, "none"), ...s.args.slice(3)]), [2, "SOURCE_DIRECTORY_MISSING"]);
  const repo = join(s.root, "repo");
  mkdirSync(join(repo, "private"), { recursive: true });
  execFileSync("git", ["init", "-q", repo]);
  assert.deepEqual(await code([...s.args.slice(0, 4), join(repo, "private", "r.json")]), [2, "PRIVATE_OUTPUT_INSIDE_A_REPOSITORY"]);
  rmSync(join(s.source, "missing29.tsv"));
  symlinkSync("/etc/hostname", join(s.source, "missing29.tsv"));
  assert.deepEqual(await code(to("linked.json")), [2, "RECONCILIATION_INCOMPLETE"]);
  // A directory that leads out of the source is not followed either.
  rmSync(join(s.source, "missing29.tsv"));
  mkdirSync(join(s.root, "elsewhere"));
  writeFileSync(join(s.root, "elsewhere", "missing29.tsv"), s.w.files["missing29.tsv"]);
  symlinkSync(join(s.root, "elsewhere"), join(s.source, "sub"));
  s.write({ ...s.w.manifest, sources: s.w.manifest.sources.map((x) => (x.path === "missing29.tsv" ? { ...x, path: "sub/missing29.tsv" } : x)) });
  assert.deepEqual(await code(to("outside.json")), [2, "RECONCILIATION_INCOMPLETE"]);
  s.write({ ...s.w.manifest, fixture: false, sources: s.w.manifest.sources.map((x) => ({ ...x, ownerClass: "agent-submission" })) });
  const real = await run(to("real.json"));
  assert.deepEqual([real.exit, real.code, real.data?.sources], [2, "RECONCILIATION_INCOMPLETE", { "refused-by-policy": 3 }]);
});
