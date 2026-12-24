import assert from "node:assert/strict";
import { test } from "node:test";
import { openIndex, type SymbolIndex } from "../../src/index/index.ts";
import { buildInventory, EVIDENCE_PACKAGES, productModules, Refusal } from "../../src/product/index.ts";
import { lock, needsProduct, product, productRepo } from "../product/support.ts";

test("index of the locked revision", needsProduct, async (t) => {
  const index: SymbolIndex = await openIndex(product(), (await buildInventory(product())).inventory);
  await t.test("every record resolves to lines at the pin", () => {
    let count = 0;
    for (const s of index.symbols()) for (const d of s.declarations) {
      const text = index.resolveSpan(d.span);
      if (s.language === "ts" && s.name !== "default") assert.ok(text.includes(s.name.split(".").at(-1)!), s.key);
      count++;
    }
    assert.ok(count > 10_000);
  });
  await t.test("finds the service that consumes export messages", () => {
    const found = index.lookup({ name: "handleExportMessage" });
    assert.equal(found.status, "found");
    if (found.status !== "found") return;
    assert.equal(found.symbol.path, "worker/services/export/handler.ts");
    assert.ok(index.callers(found.symbol.key).references.some((r) => r.span.path === "worker/queue.ts" && index.resolveSpan(r.span).includes("handleExportMessage(")));
  });
  await t.test("joins executed coverage only through the product's verifier", async () => {
    const { collectEngineeringGraph } = await productModules(product(), EVIDENCE_PACKAGES, "scripts/intelligence")
      .load<{ collectEngineeringGraph(repo: string, commit: string, tests: string[]): { digest: string; coverage: unknown; execution: { symbolId: string | null }[] } }>("scripts/intelligence/engineering-graph.ts");
    const file = "scripts/intelligence/json-schema.test.mjs", key = "scripts/intelligence/json-schema.mjs#assertValid";
    const report = collectEngineeringGraph(productRepo, lock.commit, [file]);
    const forged = structuredClone(report);
    forged.execution[0]!.symbolId = `sym_${"0".repeat(64)}`;
    await assert.rejects(index.attachExecution(forged), (e: unknown) => e instanceof Refusal && e.code === "invalid-coverage");
    assert.equal(index.tests(key).execution, "not-observed");
    await index.attachExecution(report);
    assert.deepEqual(index.tests(key).observed, [{ testFile: file, exitCode: 0 }]);
    assert.equal(index.tests("scripts/intelligence/json-schema.mjs#KEYWORDS").execution, "not-observed");
  });
});
