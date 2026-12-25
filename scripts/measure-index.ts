// Measures the symbol index against a reference list: measure-index.ts <product> <reference.json> [builder commit]
import { readFileSync } from "node:fs";
import { gateCoverage, measureCoverage, openIndex, type ReferenceSet } from "../src/index/index.ts";
import { buildInventory, GitObjectReader, openProduct, readLock } from "../src/product/index.ts";

const [repo, reference, builder] = process.argv.slice(2);
if (!repo || !reference) throw new Error("usage: measure-index.ts <product> <reference.json> [builder commit]");
const reader = openProduct(repo, readLock(new URL("../contracts/product-lock.json", import.meta.url)));
const toolchain = builder ? new GitObjectReader(repo, builder) : reader;
const index = await openIndex(reader, (await buildInventory(reader, undefined, toolchain)).inventory, toolchain);
const { missing, ...report } = measureCoverage(index, JSON.parse(readFileSync(reference, "utf8")) as ReferenceSet);
console.log(JSON.stringify({ builder: toolchain.commit, ...report, missing: missing.length, gate: gateCoverage(index, { ...report, missing }) }, null, 2));
