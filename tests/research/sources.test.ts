import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { publicInventory } from "../../scripts/source-inventory.ts";
import { sha256 } from "../../src/research/canonical.ts";
import { checkManifest } from "../../src/research/manifest.ts";
import { PERMISSIONS } from "../../src/research/permissions.ts";
import { sourcesDirectory } from "../../src/research/run.ts";
import { privateInventory, sourcesSummary } from "../../src/research/sources.ts";
import { ids, manifest, table } from "./fixtures.ts";

const NOW = Date.parse("2026-12-27T00:00:00Z"), code = (want: string) => (e: unknown) => (e as { code?: string }).code === want;
const five = Array.from({ length: 5 }, (_, i) => ({ id: `s${i}`, bytes: table(ids(1 + i, 1)) })), made = manifest(five);
const all = (answer: string, over: Record<string, string> = {}) => Object.fromEntries(PERMISSIONS.map((p) => [p, over[p] ?? answer]));
const file = (i: number, over: Record<string, unknown> = {}) => ({ sha256: sha256(five[i]!.bytes), answers: all("granted", { train: "unknown", redistribute: "denied" }), basis: "CC0-1.0", decidedBy: "person:someone", decidedAt: "2026-12-01T00:00:00Z", expiresAt: "2027-03-01T00:00:00Z", withdrawnAt: null, ...over });
const permissions = { schema: "sceno.model.research-permissions/v1", project: "synthetic", files: [file(0), file(1, { withdrawnAt: "2026-12-20T00:00:00Z" }), file(2, { expiresAt: "2026-12-26T00:00:00Z" }), file(3, { decidedAt: "2026-12-28T00:00:00Z" })] };

test("the public list is up to date, holds no research and answers nothing", () => {
  const held = JSON.parse(readFileSync(new URL("../../contracts/research/source-inventory.v1.json", import.meta.url), "utf8")) as ReturnType<typeof publicInventory>;
  assert.deepEqual(held, publicInventory(), "run node bin/run.mjs scripts/source-inventory.ts");
  assert.ok(held.rows.every((r) => PERMISSIONS.every((p) => r.rights[p] === "unknown")));
  assert.ok(held.rows.filter((r) => r.class === "research").every((r) => r.sha256 === null && r.revision === null && r.state === "not-accessible"));
  assert.equal(/drive\.google|docs\.google|https?:/.test(JSON.stringify(held)), false);
});

test("each right is its own answer, and an unknown one stays unknown", () => {
  const { rows } = privateInventory(checkManifest(made), permissions, NOW), of = (i: number) => rows.find((r) => r.id === `s${i}`)!;
  assert.deepEqual(rows.map((r) => r.state), ["listed", "withdrawn", "expired", "not-yet-decided", "nobody-answered"]);
  assert.deepEqual([of(0).rights.embed, of(0).rights.train, of(0).rights.redistribute], ["granted", "unknown", "denied"]);
  // What ended is denied. What nobody could tell stays unknown.
  for (const i of [1, 2, 3]) assert.deepEqual([of(i).rights.embed, of(i).rights.train], ["denied", "unknown"]);
  // The export claims rights for itself. That answers nothing.
  assert.ok(of(4).claims !== null && Object.values(of(4).rights).every((a) => a === "unknown"));
  assert.ok(privateInventory(checkManifest(made), null, NOW).rows.every((r) => r.state === "nobody-answered"));
  assert.throws(() => privateInventory(checkManifest(made), { ...permissions, project: "another" }, NOW), code("permissions-of-another-project"));
  const said = JSON.stringify(sourcesSummary({ schema: "sceno.model.source-inventory/v1", project: "synthetic", fixture: true, rows }));
  assert.ok(!rows.some((r) => said.includes(r.sha256!) || said.includes(`"${r.id}"`)));
});

test("the private list goes to a private file, and never into a checkout", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sceno-sources-")), out = join(dir, "list.json");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(made));
  writeFileSync(join(dir, "permissions.json"), JSON.stringify(permissions));
  assert.deepEqual(sourcesDirectory({ source: dir, out, now: NOW }).byState, { expired: 1, listed: 1, "nobody-answered": 1, "not-yet-decided": 1, withdrawn: 1 });
  assert.equal(statSync(out).mode & 0o777, 0o600);
  assert.throws(() => sourcesDirectory({ source: dir, out: join(import.meta.dirname, "list.json"), now: NOW }), code("private-output-inside-a-repository"));
  writeFileSync(join(dir, "permissions.json"), "{");
  assert.throws(() => sourcesDirectory({ source: dir, out, now: NOW }), code("permissions-shape"));
});
