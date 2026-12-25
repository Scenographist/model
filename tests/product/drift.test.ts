// In a file of its own, because it reads the whole product twice and each file has one minute.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { lock, needsProduct } from "./support.ts";

test("a comparison proposes a lock and never writes it", needsProduct, () => {
  const path = new URL("../../contracts/product-lock.json", import.meta.url);
  const [text, { mtimeMs }] = [readFileSync(path), statSync(path)];
  const r = spawnSync(process.execPath, [fileURLToPath(new URL("../../bin/sceno-model.mjs", import.meta.url)), "product", "drift", "--to", lock.commit], { encoding: "utf8", env: process.env, maxBuffer: 1 << 26 });
  assert.equal(r.status, 0, r.stdout.slice(0, 500) + r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.data.proposedLock, lock);
  assert.match(out.warnings.join(), /the lock was not changed/);
  assert.deepEqual([readFileSync(path), statSync(path).mtimeMs], [text, mtimeMs]);
});
