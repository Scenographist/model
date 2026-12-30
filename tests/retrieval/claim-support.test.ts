import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const fixture = new URL("../../contracts/evaluation/claim-support/development.v1.json", import.meta.url);

test("the development fixture defines independent alternatives and indispensable witnesses in four domains", () => {
  const { families, variants } = JSON.parse(readFileSync(fixture, "utf8")) as {
    families: Record<string, string[]>;
    variants: Record<string, { available: string[]; expected: boolean }>;
  };
  assert.deepEqual(Object.keys(families).sort(), ["knowledge", "repository", "rights", "scene"]);
  assert.ok(Object.values(families).every(names => names.length === 10 && new Set(names).size === 10));
  assert.deepEqual(variants["complete"], { available: ["primary", "constraint"], expected: true });
  assert.deepEqual(variants["alternate"], { available: ["alternate"], expected: true });
  assert.deepEqual(variants["missing"], { available: ["primary"], expected: false });
  assert.deepEqual(Object.values(variants).map(v => v.expected).sort(), [false, false, false, false, false, true, true]);
});

if (process.env["SCENO_ML_PYTHON"]) await import("./claim-support.integration.ts");
