import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadStrictRunner, PolicyEngine, Quarantine } from "../../src/policy/index.ts";
import { ProductModules } from "../../src/policy/product-modules.ts";
import { policyFrom } from "../../src/research/authority.ts";
import { sha256 } from "../../src/research/canonical.ts";
import { inspectionFrom, type InspectionPort } from "../../src/research/inspection.ts";
import { encodeLedger, ledger, secondCount } from "../../src/research/ledger.ts";
import { checkManifest, type Manifest } from "../../src/research/manifest.ts";
import { reconcile, type Inputs } from "../../src/research/reconcile.ts";
import { allow, COLUMNS, manifest, NOW, reader, syntheticRow, tsv, wave07, zip } from "./fixtures.ts";

const files = {
  "a.tsv": tsv(COLUMNS, [syntheticRow("R-1", { License: "MIT" }), syntheticRow("R-2"), syntheticRow("R-2"), ["short"], syntheticRow("R-3", { Claim: "=SUM(A1)" })]),
  "e.tsv": tsv(["Id", "Of"], [["E-1", "R-1"], ["E-2", "R-9"]]),
  "f.tsv": tsv(["Id", "Field", "Old", "New"], [["R-1", "version", "1.0", "2.0"]]),
};
const specs = [
  { id: "a", bytes: files["a.tsv"] },
  { id: "e", bytes: files["e.tsv"], over: { role: "evidence", population: "proof", refersTo: "wave", columns: { id: "Id", resourceId: "Of" } } },
  { id: "f", bytes: files["f.tsv"], over: { role: "correction", population: "fixes", refersTo: "wave", tab: "corrections", columns: { id: "Id", field: "Field", from: "Old", to: "New" } } },
];
const run = (m: unknown, held: Record<string, Buffer>, more: Partial<Inputs> = {}) => reconcile(m, { policy: allow, principal: "p", now: NOW, read: reader(held), ...more });

test("every row has one ledger line with locator, digests, rights and disposition", () => {
  const report = run(manifest(specs), files), rows = ledger(report);
  assert.deepEqual(rows.map((r) => [r.locator.row, r.canonicalId, r.disposition, r.version]), [
    ["e:2", "wave:R-1", "linked-evidence", "2.0"], ["e:3", null, "orphan-evidence", null], ["f:2", "wave:R-1", "correction-applied", "2.0"],
    ["a:2", "wave:R-1", "catalogued", "2.0"], ["a:3", "wave:R-2", "catalogued", "1.0"], ["a:4", "wave:R-2", "duplicate", "1.0"], ["a:5", null, "quarantined", null], ["a:6", null, "quarantined", null],
  ].sort((x, y) => rows.findIndex((r) => r.locator.row === x[0]) - rows.findIndex((r) => r.locator.row === y[0])));
  assert.equal(rows.length, 8);
  assert.ok(rows.every((r) => r.rights.granted.length === 0 && r.verification === "unverified" && /^[0-9a-f]{64}$/.test(r.digests.file + "") && r.locator.fileId.startsWith("synthetic-file-") && r.access.owner === "synthetic"));
  const first = rows.find((r) => r.locator.row === "a:2")!;
  assert.deepEqual([first.evidence.rows, first.rights.license, first.rights.claimed.retrieval, rows.find((r) => r.locator.row === "f:2")!.locator.tab], [1, "claimed", "claimed", "corrections"]);
  // No cell leaves with it, and the same input gives the same bytes.
  const text = encodeLedger(report).toString("utf8");
  assert.doesNotMatch(text, /Claim of|example\.invalid|SUM/);
  assert.deepEqual([text.trimEnd().split("\n").length, JSON.parse(text.split("\n")[0]!).rows], [9, 8]);
  assert.equal(encodeLedger(run(manifest(specs), files)).toString("utf8"), text);
});

test("a second route counts the raw bytes and must agree", () => {
  const w = wave07(), m = checkManifest(w.manifest), report = run(m, w.files), read = reader(w.files);
  assert.deepEqual(secondCount(m, report, read).map((c) => [c.rows, c.distinctIds, c.agrees]), [[121, 121, true], [12, 12, true], [29, 29, true]]);
  const odd = checkManifest(manifest(specs)), mixed = run(odd, files);
  assert.deepEqual(secondCount(odd, mixed, reader(files)).map((c) => [c.source, c.rows, c.distinctIds, c.agrees]), [["a", 5, 2, true], ["e", 2, 2, true], ["f", 1, 1, true]]);
  // Quotes, blank lines, line ends inside a cell, and JSON.
  const csv = Buffer.from('id,note\r\nR-1,"two\nlines, ""quoted"""\r\n\r\nR-2,\r\nR-2,x,y\r\nR-3,a'), json = Buffer.from(JSON.stringify([{ id: "J-1", n: 1 }, { id: "J-1", n: 2 }, { id: "J-2" }, 7]));
  const other = checkManifest(manifest([{ id: "c", bytes: csv, over: { format: "csv", path: "c.csv", columns: { id: "id" } } }, { id: "j", bytes: json, over: { format: "json", path: "j.json", population: "j", refersTo: "j", columns: { id: "id" } } }, { id: "t", bytes: csv, over: { role: "document", format: "text", path: "c.csv", population: "t", refersTo: "t", columns: {} } }]));
  const held = { "c.csv": csv, "j.json": json }, both = run(other, held);
  assert.deepEqual(secondCount(other, both, reader(held)).map((c) => [c.rows, c.distinctIds, c.agrees]), [[4, 3, true], [4, 1, true], [null, null, null]]);
  // A report that lost or doubled a row is caught, and so is a file that was exchanged in between.
  assert.deepEqual(secondCount(m, { ...report, rows: report.rows.slice(1) }, read).filter((c) => c.agrees === false).length, 1);
  assert.throws(() => secondCount(m, report, () => Buffer.from("x")), { code: "source-changed" });
});

const real = (m: { sources: object[] }): Manifest => checkManifest({ ...m, fixture: false, sources: m.sources.map((s) => ({ ...s, ownerClass: "agent-submission" })) });
test("a real file is not opened before the quarantine has looked at it", () => {
  const w = wave07(), m = real(w.manifest), states = (inspection?: InspectionPort) => run(m, w.files, inspection ? { inspection } : {}).sources.map((s) => `${s.state} ${s.code}`);
  assert.deepEqual(new Set(states()), new Set(["not-inspected no-inspection-installed"]));
  assert.deepEqual(new Set(states({ inspect: () => { throw new Error("private detail"); } })), new Set(["not-inspected inspection-failed"]));
  assert.deepEqual(new Set(states({ inspect: () => ({ outcome: "refused", code: "active-content" }) })), new Set(["refused-by-inspection active-content"]));
  assert.deepEqual(new Set(states({ inspect: () => ({ outcome: "yes" as never, code: "ok" }) })), new Set(["not-inspected ok"]));
  assert.deepEqual(new Set(states({ inspect: () => ({ outcome: "clean", code: "ok" }) })), new Set(["ingested null"]));
});

const repo = process.env["SCENO_PRODUCT_PATH"];
test("with the quarantine of #5: the bundle and the separate table pass its sandbox, hostile ones do not", { skip: repo ? false : "needs SCENO_PRODUCT_PATH" }, async (t) => {
  const product = ProductModules.open(repo);
  const base = mkdtempSync(join(tmpdir(), "sceno-research-q-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const runner = await loadStrictRunner(product);
  if (!runner.strictIsolationAvailable()) return t.skip("no strict isolation on this machine");
  const engine = new PolicyEngine({ operators: [{ id: "registrar", kind: "service" }], clock: () => NOW, isolationAvailable: () => true });
  engine.grant("registrar", { id: "look", principal: "reader", project: "synthetic", purpose: "inspection", operations: ["file-parse"], expiresAt: NOW + 3_600_000 } as never);
  const quarantine = await Quarantine.open({ dir: join(base, "q"), engine, product, runner }), inspection = inspectionFrom(engine, quarantine, "reader"), policy = policyFrom(engine, "operator");
  const enter = (held: Record<string, Buffer>, known = true) => { if (known) for (const bytes of Object.values(held)) engine.registerAsset("registrar", { digest: sha256(bytes), project: "synthetic", origin: "synthetic-fixture", classification: ["internal"], synthetic: true, inspection: "not-inspected", rights: null } as never); };
  const w = wave07();
  // Nobody registered the files yet, so policy keeps them closed.
  assert.deepEqual(new Set(run(real(w.manifest), w.files, { policy, inspection, principal: "reader" }).sources.map((s) => s.state)), new Set(["refused-by-policy"]));
  enter(w.files);
  const good = run(real(w.manifest), w.files, { policy, inspection, principal: "reader" });
  assert.deepEqual([good.complete, good.sources.map((s) => s.state)], [true, ["ingested", "ingested", "ingested"]], JSON.stringify(good.sources.map((s) => s.code)));
  assert.equal(good.admitted, 0);
  const bad = { "x.zip": zip({ "t.tsv": tsv(["Entry ID"], [["R-1"]]), "run.html": Buffer.from("<script>1</script>") }) };
  enter(bad);
  const m = real(manifest([{ id: "x", bytes: bad["x.zip"], over: { path: "x.zip", member: "t.tsv", columns: { id: "Entry ID" } } }]));
  assert.deepEqual(run(m, bad, { policy, inspection, principal: "reader" }).sources.map((s) => [s.state, s.code, s.rows]), [["refused-by-inspection", "active-content", 0]]);
});
