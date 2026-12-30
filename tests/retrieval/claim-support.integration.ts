// Runs against the real, locked Python verifier when explicitly prepared.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sha256 } from "../../src/research/canonical.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const python = process.env["SCENO_ML_PYTHON"];
assert.ok(python, "set SCENO_ML_PYTHON to the locked interpreter");

test("the locked verifier measures complete proof, removal and alternate paths by domain", () => {
  const child = spawnSync(python!, ["-B", "-m", "tests.retrieval.test_claim_support"], {
    cwd: root + "ml", encoding: "utf8", env: { PYTHONPATH: root + "ml/src", PATH: "/usr/bin:/bin" },
  });
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout) as {
    fixtureSha256: string;
    families: number;
    variants: number;
    armsByDomain: Record<string, Record<string, Record<string, number>>>;
    learnedQualification: string;
  };
  assert.equal(result.fixtureSha256, sha256(readFileSync(root + "contracts/evaluation/claim-support/development.v1.json")));
  assert.deepEqual([result.families, result.variants, result.learnedQualification], [40, 7, "blocked"]);
  assert.deepEqual(Object.keys(result.armsByDomain).sort(), ["knowledge", "repository", "rights", "scene"]);
  for (const arms of Object.values(result.armsByDomain)) {
    const proof = arms["typed-support"]!;
    assert.deepEqual(
      [proof["queries"], proof["completeClaims"], proof["declined"], proof["alternatePathsRecovered"]],
      [70, 20, 50, 10],
    );
    assert.deepEqual([proof["falseRefusals"], proof["unsupportedAccepts"], proof["unauthorizedCitations"]], [0, 0, 0]);
    assert.ok(arms["lexical"]!["unsupportedAccepts"]! > 0);
    assert.ok(arms["computed-hybrid"]!["unsupportedAccepts"]! > 0);
  }
});
