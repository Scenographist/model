import assert from "node:assert/strict";
import { test } from "node:test";
import { gateCoverage, measureCoverage, openIndex, recheck, SymbolIndex, type ReferenceSet, type SourceSpan } from "../../src/index/index.ts";
import { buildInventory, productGraph, Refusal } from "../../src/product/index.ts";
import { needsProduct, product, SyntheticRepo } from "../product/support.ts";

const FILES = {
  "package.json": "{}",
  "shared/math.ts": [
    "export function scale(v: number): number;",
    "export function scale(v: string): string;",
    "export function scale(v: unknown) {",
    "  return v;",
    "}",
    "export const limitSchema = z.object({});",
    "export type Limit = typeof limitSchema;",
    "export class Meter {",
    "  read() { return scale(1); }",
    "}",
    "",
  ].join("\n"),
  "shared/api.ts": 'export { scale as resize } from "./math";\nexport * as math from "./math";\n',
  "shared/alias.ts": 'import { scale as grow } from "./math";\nexport const grown = () => grow(2);\n',
  // The parameter hides the import: `scale(1)` in `shadowed` calls the argument.
  "shared/shadow.ts": 'import { scale } from "./math";\nexport function shadowed(scale: (v: number) => number) {\n  return scale(1);\n}\nexport const real = () => scale(3);\n',
  "shared/renamed-use.ts": 'import { resize } from "./api";\nexport const viaExport = () => resize(4);\n',
  "shared/namespace.ts": 'import { math } from "./api";\nimport * as m from "./math";\nexport const viaNamespace = () => [math.scale(5), m.scale(6)];\n',
  "shared/lazy.ts": 'export async function awaited() {\n  const { scale: s } = await import("./math");\n  return s(7);\n}\nexport const later = () => import("./math").then((x) => x);\n',
  "shared/loose.ts": "export const read = (thing: any) => thing.read();\n",
  "shared/ring-a.ts": 'import { b } from "./ring-b";\nexport const a = () => b();\n',
  "shared/ring-b.ts": 'import { a } from "./ring-a";\nexport const b = () => a();\n',
  "worker/api.ts": 'import { grown } from "../shared/alias";\napp.get("/api/scale", () => grown());\n',
  "worker/one.ts": "export const twin = 1;\n",
  "worker/two.ts": "export const twin = 2;\n",
  "worker/test/math.test.ts": 'import { scale } from "../../shared/math";\nscale(8);\n',
  "worker/test/other.test.ts": 'import { Meter } from "../../shared/math";\nnew Meter();\n',
  "scripts/tool.py": "def run():\n    return 1\n",
  "migrations/0001.sql": "CREATE TABLE items (id TEXT);\n",
};
const at = async (repo: SyntheticRepo, commit: string) => {
  const reader = repo.reader(commit);
  return openIndex(reader, (await buildInventory(reader, undefined, product())).inventory, product());
};
const refuses = (code: string) => (error: unknown) => error instanceof Refusal && error.code === code;

test("synthetic index", needsProduct, async (t) => {
  const repo = new SyntheticRepo();
  t.after(() => repo.remove());
  const base = repo.commit(FILES);
  const index = await at(repo, base);
  const where = (list: readonly { span: SourceSpan | null }[]) => list.map((r) => `${r.span?.path}:${r.span?.startLine}`);
  const next = async (files: Record<string, string | null>) => { repo.git("checkout", "-q", "-B", "work", base); return at(repo, repo.commit(files)); };

  await t.test("finds an exact name, keeps overloads together and never picks between files", () => {
    const scale = index.lookup({ name: "scale" });
    assert.equal(scale.status, "found");
    if (scale.status !== "found") return;
    assert.equal(scale.symbol.overloads, 3);
    assert.deepEqual(scale.symbol.declarations.map((d) => [d.kind, d.span.startLine, d.span.endLine]), [["function", 1, 1], ["function", 2, 2], ["function", 3, 5]]);
    for (const d of scale.symbol.declarations) { assert.match(d.productId ?? "", /^sym_[0-9a-f]{64}$/); assert.ok(index.resolveSpan(d.span).startsWith("export function scale")); }
    const twin = index.lookup({ name: "twin" });
    assert.equal(twin.status === "ambiguous" && twin.total, 2);
    assert.equal(index.lookup({ name: "twin", path: "worker/two.ts" }).status, "found");
    assert.equal(index.lookup({ name: "SCALE" }).status, "missing");
    assert.equal(index.lookup({ name: "run", language: "sql" }).status, "missing");
  });
  await t.test("callers follow aliases, re-exports, namespaces and awaited imports, and not a shadowing name", () => {
    const { references, unresolved, complete } = index.callers("shared/math.ts#scale");
    assert.deepEqual(where(references), [
      "shared/alias.ts:2", "shared/lazy.ts:3", "shared/math.ts:9", "shared/namespace.ts:3", "shared/renamed-use.ts:2", "shared/shadow.ts:5", "worker/test/math.test.ts:2",
    ]);
    assert.equal(references.find((r) => r.span.path === "shared/math.ts")!.within, "shared/math.ts#Meter.read");
    assert.deepEqual(unresolved.map((u) => [u.reason, u.span?.startLine]), [["dynamic-import", 5]]);
    assert.equal(complete, false);
  });
  await t.test("a member call on an unknown receiver is unresolved and never counted", () => {
    const read = index.callers("shared/math.ts#Meter.read");
    assert.deepEqual(read.references, []);
    assert.deepEqual(where(read.unresolved.filter((u) => u.reason === "member-unbound")), ["shared/loose.ts:1"]);
  });
  await t.test("says that Python and SQL references are not resolved", () => {
    for (const key of ["scripts/tool.py#run", "migrations/0001.sql#items"]) {
      const r = index.references(key);
      assert.equal(r.complete, false);
      assert.equal(r.unresolved[0]!.reason, "unsupported-language");
    }
  });
  await t.test("traversal ends on a cycle and reports its limits", () => {
    assert.deepEqual(index.traverse("shared/ring-a.ts", "dependencies").nodes, [{ path: "shared/ring-b.ts", depth: 1 }]);
    assert.deepEqual(index.impact("shared/ring-a.ts#a").symbols, [{ key: "shared/ring-b.ts#b", depth: 1 }]);
    const one = index.traverse("shared/math.ts", "dependents", { depth: 1 });
    assert.equal(one.truncated, true);
    assert.ok(!one.nodes.some((n) => n.path === "worker/api.ts"));
    assert.throws(() => index.traverse("shared/math.ts", "dependents", { depth: 0 }), refuses("invalid-limit"));
    assert.throws(() => index.traverse("nope.ts", "dependents"), refuses("missing-path"));
  });
  await t.test("impact reaches routes and tests through the symbols that call it", () => {
    const impact = index.impact("shared/math.ts#scale");
    assert.deepEqual(impact.routes.map((r) => r.path), ["/api/scale"]);
    assert.deepEqual(impact.components, ["shared", "worker"]);
    assert.ok(impact.tests.includes("worker/test/math.test.ts"));
    assert.equal(impact.complete, false);
  });
  await t.test("tests separate a file link from a test that names the symbol, and claim no execution", () => {
    const links = index.tests("shared/math.ts#scale");
    assert.deepEqual(links.linked.map((l) => [l.file, l.namesSymbol]), [["worker/test/math.test.ts", true], ["worker/test/other.test.ts", false]]);
    assert.equal(links.execution, "not-observed");
  });
  await t.test("a removed test disappears from the links", async () => {
    const without = await next({ "worker/test/math.test.ts": null });
    assert.deepEqual(without.tests("shared/math.ts#scale").linked.map((l) => l.file), ["worker/test/other.test.ts"]);
  });
  await t.test("rechecks a symbol after a move, a rename, an edit, a copy and a removal", async () => {
    const twin = "worker/one.ts#twin", alias = "shared/alias.ts#grown", text = FILES["shared/alias.ts"];
    assert.equal(recheck(index, index, alias).status, "current");
    assert.equal(recheck(index, await next({ "worker/one.ts": null, "worker/three.ts": FILES["worker/one.ts"] }), twin).status, "moved");
    const renamed = recheck(index, await next({ "shared/alias.ts": text.replace("grown", "enlarged"), "worker/api.ts": null }), alias);
    assert.equal(renamed.status === "renamed" && renamed.symbol.key, "shared/alias.ts#enlarged");
    assert.equal(recheck(index, await next({ "shared/alias.ts": text.replace("2", "9") }), alias).status, "changed");
    assert.equal(recheck(index, await next({ "worker/one.ts": null, "worker/a.ts": FILES["worker/one.ts"], "worker/b.ts": FILES["worker/one.ts"] }), twin).status, "ambiguous");
    assert.equal(recheck(index, await next({ "worker/one.ts": null }), twin).status, "removed");
  });
  await t.test("spans and quotes fail on another commit, a changed blob, a bad line and a wrong quote", async () => {
    const { span } = index.get("shared/math.ts#Limit").declarations[0]!;
    index.verifyQuote(span, "typeof limitSchema");
    assert.throws(() => index.verifyQuote(span, "typeof otherSchema"), refuses("quote-mismatch"));
    assert.throws(() => index.verifyQuote(span, " "), refuses("quote-mismatch"));
    assert.throws(() => index.resolveSpan({ ...span, blob: "0".repeat(40) }), refuses("blob-mismatch"));
    assert.throws(() => index.resolveSpan({ ...span, path: "../secret" }), refuses("missing-path"));
    assert.throws(() => index.resolveSpan({ ...span, endLine: 99 }), refuses("invalid-span"));
    const later = await next({ "shared/math.ts": `// moved\n${FILES["shared/math.ts"]}` });
    assert.throws(() => later.resolveSpan(span), refuses("stale-revision"));
    assert.throws(() => later.resolveSpan({ ...span, commit: later.commit }), refuses("blob-mismatch"));
  });
  await t.test("refuses mixed revisions, a duplicate path and coverage of another commit", async () => {
    const reader = repo.reader(base);
    const { graph } = await productGraph(reader, product());
    const later = await next({ "worker/one.ts": "export const twin = 3;\n" });
    assert.throws(() => new SymbolIndex(reader, later.inventory, graph), refuses("revision-mismatch"));
    const twice = { ...index.inventory, files: [...index.inventory.files, index.inventory.files[0]!] };
    assert.throws(() => new SymbolIndex(reader, twice, graph), refuses("duplicate-path"));
    await assert.rejects(index.attachExecution({ contract: "scenographist.engineering-graph/v1", graph: { commit: later.commit } }), refuses("stale-coverage"));
    await assert.rejects(index.attachExecution({ contract: "scenographist.engineering-graph/v1", graph: { commit: base }, coverage: {}, mutation: null }, product()), refuses("invalid-coverage"));
  });
  await t.test("the same revision gives the same answers", async () => {
    const again = await at(repo, base);
    for (const ask of [(i: SymbolIndex) => i.callers("shared/math.ts#scale"), (i: SymbolIndex) => i.impact("shared/math.ts#scale"), (i: SymbolIndex) => [...i.symbols()]]) assert.deepEqual(ask(again), ask(index));
  });

  // Written by hand from the text above, not from the index.
  const blob = (p: string) => index.inventory.files.find((f) => f.path === p)!.blob;
  const reference = (symbols: [string, number][]): ReferenceSet => ({
    contract: "scenographist-model.symbol-reference/v1", commit: base, tools: ["written by hand"], reviewedBy: null, excluded: [],
    files: [{ path: "shared/math.ts", blob: blob("shared/math.ts"), language: "ts", symbols }],
  });
  await t.test("coverage counts what is missing, and the gate stays shut without review or below 90%", () => {
    const whole = reference([["scale", 1], ["scale", 2], ["scale", 3], ["limitSchema", 6], ["Limit", 7], ["Meter", 8]]);
    const full = measureCoverage(index, whole);
    assert.deepEqual([full.overall.recall, full.unmatched, full.missing], [1, 0, []]);
    assert.deepEqual(gateCoverage(index, full).reasons, ["the reference set has no independent reviewer"]);
    assert.equal(gateCoverage(index, measureCoverage(index, { ...whole, reviewedBy: "someone" })).open, true);
    const partial = measureCoverage(index, { ...reference([["scale", 1], ["scale", 1], ["absent", 4]]), reviewedBy: "someone" });
    assert.deepEqual(partial.missing.map((m) => m.name), ["scale", "absent"]);
    assert.equal(gateCoverage(index, partial).open, false);
    assert.throws(() => gateCoverage(index, full, 0.5), refuses("invalid-limit"));
    assert.throws(() => gateCoverage(index, partial, Number.NaN), refuses("invalid-limit"));
  });
  await t.test("coverage refuses a stale, altered or duplicated reference", () => {
    const whole = reference([["scale", 1]]);
    assert.throws(() => measureCoverage(index, { ...whole, commit: "0".repeat(40) }), refuses("stale-coverage"));
    assert.throws(() => measureCoverage(index, { ...whole, files: [{ ...whole.files[0]!, blob: "0".repeat(40) }] }), refuses("blob-mismatch"));
    assert.throws(() => measureCoverage(index, { ...whole, files: [whole.files[0]!, whole.files[0]!] }), refuses("duplicate-path"));
    assert.throws(() => measureCoverage(index, { ...whole, files: [{ ...whole.files[0]!, language: "python" }] }), refuses("invalid-reference"));
    assert.equal(gateCoverage(index, measureCoverage(index, { ...whole, files: [] })).open, false);
  });
});
