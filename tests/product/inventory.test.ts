import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildInventory, checkInventory, compareInventories, explainFreshness, openProduct, Refusal, serializeInventory, summarize, type Drift, type Inventory, type SourceClaim } from "../../src/product/index.ts";
import { lock, needsProduct, product, productRepo, SyntheticRepo } from "./support.ts";

const CORE = `import { helper } from "./helper";
export function scale(v: number) {
  return helper(v);
}
export const itemSchema = z.object({ id: z.string() });
export interface Item { id: string }
`;
const FILES = {
  "package.json": "{}",
  "shared/helper.ts": "export const helper = (v: number) => v * 2;\n",
  "shared/core.ts": CORE,
  "shared/alone.ts": "export const alone = 1;\n",
  "shared/lazy.ts": "export const lazy = (name: string) => import(name);\n",
  "worker/api.ts": 'import { scale } from "../shared/core";\napp.get("/api/items", scale);\n',
  "worker/test/core.test.ts": 'import { scale } from "../../shared/core";\nscale(1);\n',
  "migrations/0001_init.sql": "CREATE TABLE items (id TEXT);\n",
  "gpu/sam3d/run.py": "def run():\n    return 1\n",
  "script/tool.ts": 'import { scale } from "../shared/core";\nexport const tool = scale;\n',
  "wrangler.toml": '[[r2_buckets]]\nbinding = "BUCKET"\nbucket_name = "one"\n',
  "attached_assets/logo.png": "not opened",
  ".env": "TOKEN=CANARY-SECRET-1\n",
  "worker/.dev.vars": "TOKEN=CANARY-SECRET-2\n",
  "deployment/signing.pem": "CANARY-SECRET-3\n",
  "wrangler.production.example.toml": "[vars]\nMODE = \"x\"\n",
  "client/src/app.tsx": "export const App = 1;\n",
  "docs/guide.md": "CANARY-SECRET-4\n",
};

let repo: SyntheticRepo;
let base: string;
let first: Inventory;
const at = async (commit: string, previous?: Inventory) => (await buildInventory(repo.reader(commit), previous, product())).inventory;
const changed = async (files: Record<string, string | null>): Promise<{ drift: Drift; next: Inventory }> => {
  repo.git("checkout", "-q", "-B", "work", base);
  const next = await at(repo.commit(files), first);
  return { drift: compareInventories(first, next), next };
};
const claim = (path: string, symbol?: string): SourceClaim => ({ id: `${path}#${symbol ?? ""}`, commit: base, path, blob: first.files.find((f) => f.path === path)!.blob, ...(symbol ? { symbol } : {}), startLine: 1, endLine: 1 });

test("synthetic repository", needsProduct, async (t) => {
  repo = new SyntheticRepo();
  t.after(() => repo.remove());
  base = repo.commit(FILES);
  first = await at(base);

  await t.test("separates linked, unlinked, unknown and not-applicable coverage", () => {
    const coverage = Object.fromEntries(first.files.map((f) => [f.path, f.coverage]));
    assert.equal(coverage["shared/core.ts"], "static-test-link");
    assert.equal(coverage["shared/helper.ts"], "static-test-link");
    assert.equal(coverage["shared/alone.ts"], "no-static-test-link");
    assert.equal(coverage["script/tool.ts"], "unknown");
    assert.equal(coverage["migrations/0001_init.sql"], "unknown");
    assert.equal(coverage["attached_assets/logo.png"], "not-applicable");
  });
  await t.test("records schemas, routes, tables, spans, dynamic imports and unopened assets", () => {
    const file = (p: string) => first.files.find((f) => f.path === p)!;
    assert.deepEqual(file("shared/core.ts").interfaces.map((d) => [d.name, d.kind, d.line, d.endLine]), [["scale", "function", 2, 4], ["itemSchema", "schema", 5, 5], ["Item", "interface", 6, 6]]);
    assert.equal(file("shared/core.ts").interfaces[0]!.signature, "export function scale(v: number)");
    assert.deepEqual(file("worker/api.ts").routes.map((r) => [r.method, r.path]), [["get", "/api/items"]]);
    assert.equal(file("migrations/0001_init.sql").interfaces[0]!.name, "items");
    assert.deepEqual(file("shared/lazy.ts").unknowns.map((u) => u.reason), ["dynamic-import"]);
    assert.deepEqual(file("script/tool.ts").dependencies, ["shared/core.ts"]);
    assert.equal(file("attached_assets/logo.png").content, "metadata-only");
    assert.deepEqual(first.evidence, { source: "static-git-objects", runtime: "not-observed", deployed: "not-observed" });
  });
  await t.test("files that can hold secrets are listed and never read into the inventory", () => {
    for (const path of [".env", "worker/.dev.vars", "deployment/signing.pem", "docs/guide.md"]) {
      const f = first.files.find((x) => x.path === path)!;
      assert.deepEqual([f.content, f.interfaces, f.routes, f.dependencies], ["metadata-only", [], [], []], path);
    }
    assert.ok(!Buffer.from(serializeInventory(first)).toString().includes("CANARY-SECRET"));
  });
  await t.test("says what each path is for, and never that it runs", () => {
    const of = (p: string) => { const f = first.files.find((x) => x.path === p)!; return [f.subsystem, f.role, f.runtimeClass]; };
    assert.deepEqual(of("worker/api.ts"), ["worker", "source", "cloudflare-worker"]);
    assert.deepEqual(of("worker/test/core.test.ts"), ["worker", "test", "test-only"]);
    assert.deepEqual(of("shared/core.ts"), ["shared", "source", "worker-and-browser-library"]);
    assert.deepEqual(of("client/src/app.tsx"), ["client", "source", "browser"]);
    assert.deepEqual(of("migrations/0001_init.sql"), ["migrations", "migration", "d1-migration"]);
    assert.deepEqual(of("gpu/sam3d/run.py"), ["gpu", "source", "gpu-host"]);
    assert.deepEqual(of("wrangler.toml"), ["root", "deployment-config", "declared-config"]);
    assert.deepEqual(of("wrangler.production.example.toml"), ["root", "deployment-config", "example-config"]);
    assert.deepEqual(of("attached_assets/logo.png"), ["attached_assets", "asset", "asset"]);
  });
  await t.test("two builds are byte-identical, with and without a tampered working tree", async () => {
    repo.write({ "shared/core.ts": "tampered" });
    assert.equal(serializeInventory(await at(base)), serializeInventory(first));
    repo.git("checkout", "-q", "--", ".");
  });
  await t.test("an incremental build equals a full build and reuses unchanged files", async () => {
    repo.git("checkout", "-q", "-B", "work", base);
    const sha = repo.commit({ "shared/helper.ts": "export const helper = (v: number) => v * 3;\n", "script/new.ts": 'import "../shared/core";\n' });
    const incremental = await buildInventory(repo.reader(sha), first, product());
    assert.equal(serializeInventory(incremental.inventory), serializeInventory(await at(sha)));
    assert.equal(incremental.computed, 2);
    assert.ok(incremental.reused > 5);
  });
  await t.test("a tampered previous inventory is refused", async () => {
    const bad = structuredClone(first) as unknown as { files: { blob: string }[] };
    bad.files[0]!.blob = "0".repeat(40);
    await assert.rejects(at(base, bad as unknown as Inventory), (e: unknown) => e instanceof Refusal && e.code === "invalid-inventory");
  });
  await t.test("a changed body makes its claim stale and its importers' claims a recheck", async () => {
    const { drift, next } = await changed({ "shared/helper.ts": "export const helper = (v: number) => v * 9;\n" });
    assert.deepEqual(drift.interfaces.map((i) => [i.change, i.name, i.compatibility]), [["changed", "helper", "unknown"]]);
    assert.equal(drift.lockUpdated, false);
    assert.equal(explainFreshness(claim("shared/helper.ts", "helper"), first, next).status, "stale");
    const importer = explainFreshness(claim("worker/api.ts"), first, next);
    assert.equal(importer.status, "recheck");
    assert.deepEqual(importer.reasons[0]!.via, ["worker/api.ts", "shared/core.ts", "shared/helper.ts"]);
    assert.equal(explainFreshness(claim("shared/alone.ts", "alone"), first, next).status, "current");
  });
  await t.test("a moved symbol is reported as moved, and a removed one as removed", async () => {
    const moved = await changed({ "shared/alone.ts": "export const other = 2;\n", "shared/moved.ts": "export const alone = 1;\n" });
    assert.deepEqual(moved.drift.interfaces.filter((i) => i.name === "alone").map((i) => [i.change, i.from, i.path, i.compatibility]), [["moved", "shared/alone.ts", "shared/moved.ts", "incompatible"]]);
    assert.equal(explainFreshness(claim("shared/alone.ts", "alone"), first, moved.next).reasons[0]!.code, "symbol-moved");
    const gone = await changed({ "shared/alone.ts": "export const other = 2;\n" });
    assert.equal(explainFreshness(claim("shared/alone.ts", "alone"), first, gone.next).reasons[0]!.code, "symbol-removed");
    const renamed = await changed({ "shared/alone.ts": null, "shared/renamed.ts": FILES["shared/alone.ts"] });
    assert.deepEqual(renamed.drift.files.renamed, [{ from: "shared/alone.ts", to: "shared/renamed.ts" }]);
  });
  await t.test("lines that shift are reported without calling the text stale", async () => {
    const { next } = await changed({ "shared/alone.ts": "// a comment\nexport const alone = 1;\n" });
    const result = explainFreshness(claim("shared/alone.ts", "alone"), first, next);
    assert.deepEqual(result.reasons.map((r) => r.code), ["file-changed-around-symbol", "lines-moved"]);
    assert.notEqual(result.status, "current");
  });
  await t.test("a mutated or removed test is named as the reason", async () => {
    const edited = await changed({ "worker/test/core.test.ts": 'import { scale } from "../../shared/core";\nscale(2);\n' });
    assert.ok(explainFreshness(claim("shared/core.ts", "scale"), first, edited.next).reasons.some((r) => r.code === "test-changed"));
    const removed = await changed({ "worker/test/core.test.ts": null });
    assert.ok(explainFreshness(claim("shared/core.ts", "scale"), first, removed.next).reasons.some((r) => r.code === "test-link-lost"));
    assert.ok(removed.drift.interfaces.some((i) => i.surface === "test" && i.change === "removed" && i.compatibility === "unknown"));
  });
  await t.test("binding, route, schema and migration changes are classified", async () => {
    const { drift } = await changed({
      "wrangler.toml": '[[r2_buckets]]\nbinding = "BUCKET"\nbucket_name = "two"\n',
      "worker/api.ts": 'import { scale } from "../shared/core";\napp.get("/api/things", scale);\n',
      "migrations/0001_init.sql": "CREATE TABLE items (id TEXT, n INTEGER);\n",
      "migrations/0002_more.sql": "CREATE TABLE more (id TEXT);\n",
      "shared/core.ts": CORE.replace("id: z.string()", "id: z.number()"),
    });
    const got = (surface: string) => drift.interfaces.filter((i) => i.surface === surface).map((i) => `${i.change}:${i.name}:${i.compatibility}`);
    assert.deepEqual(got("binding"), ["changed:top-level:r2_buckets:BUCKET:unknown"]);
    assert.deepEqual(got("route").sort(), ["added:GET /api/things:compatible", "removed:GET /api/items:incompatible"]);
    assert.deepEqual(got("schema"), ["changed:itemSchema:unknown"]);
    assert.deepEqual(got("migration"), ["changed:migrations/0001_init.sql:incompatible", "added:migrations/0002_more.sql:compatible"]);
    assert.deepEqual(drift.globalInputs, ["wrangler.toml"]);
  });
  await t.test("claims for another revision or blob are refused", async () => {
    const { next } = await changed({ "docs/x.md": "x" });
    for (const [bad, code] of [[{ ...claim("shared/core.ts"), commit: "f".repeat(40) }, "revision-mismatch"], [{ ...claim("shared/core.ts"), blob: "0".repeat(40) }, "invalid-claim"], [claim("shared/core.ts", "nope"), "invalid-claim"]] as const)
      assert.throws(() => explainFreshness(bad, first, next), (e: unknown) => e instanceof Refusal && e.code === code);
  });
});

test("the locked product revision", needsProduct, async (t) => {
  let inventory: Inventory;
  await t.test("opens only as a clean checkout of the lock", () => {
    assert.equal(openProduct(productRepo, lock).tree, lock.tree);
  });
  await t.test("accounts for every tracked blob", async () => {
    inventory = (await buildInventory(product())).inventory;
    checkInventory(inventory);
    assert.equal(inventory.files.length, 2681);
    assert.deepEqual(inventory.files.map((f) => f.path).sort(), product().entries.map((e) => e.path).sort());
    const { byCoverage } = summarize(inventory);
    assert.equal(Object.values(byCoverage).reduce((a, b) => a + b), 2681);
    assert.ok(byCoverage.unknown! > 0 && byCoverage["no-static-test-link"]! > 0);
  });
  await t.test("traces an edit from the editor to a receiver at exact lines", () => {
    assert.equal(inventory.trace.length, 10);
    for (const step of inventory.trace) assert.equal(product().text(step.path).split(/\r?\n/)[step.line - 1]!.trim(), step.quote);
  });
  await t.test("a comparison proposes a lock and never writes it", async () => {
    const path = new URL("../../contracts/product-lock.json", import.meta.url);
    const [text, { mtimeMs }] = [readFileSync(path), statSync(path)];
    const r = spawnSync(process.execPath, [fileURLToPath(new URL("../../bin/sceno-model.mjs", import.meta.url)), "product", "drift", "--to", lock.commit], { encoding: "utf8", env: process.env, maxBuffer: 1 << 26 });
    assert.equal(r.status, 0, r.stdout.slice(0, 500) + r.stderr);
    const out = JSON.parse(r.stdout);
    assert.deepEqual(out.data.proposedLock, lock);
    assert.match(out.warnings.join(), /the lock was not changed/);
    assert.deepEqual([readFileSync(path), statSync(path).mtimeMs], [text, mtimeMs]);
  });
  await t.test("lists the SceneGraph binding as declared, not live", () => {
    const scene = inventory.bindings.filter((b) => b.name === "SCENE_GRAPH");
    assert.deepEqual(scene.map((b) => [b.environment, b.status]), [["top-level", "declared"], ["preview", "declared"], ["production", "declared"]]);
    assert.equal(inventory.evidence.deployed, "not-observed");
  });
});
