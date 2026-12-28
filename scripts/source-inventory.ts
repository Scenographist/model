/**
 * `node bin/run.mjs scripts/source-inventory.ts [--check]` writes contracts/research/source-inventory.v1.json: the
 * sources that can be named in public. Research shows as what was asked for, without a digest, because nobody has
 * exported it. The private list is made by `privateInventory` in src/research/sources.ts.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sha256 } from "../src/research/canonical.ts";
import { exportRequest } from "../src/research/export-request.ts";
import { SOURCES_SCHEMA, unanswered, type SourceInventory, type SourceRow } from "../src/research/sources.ts";

const root = fileURLToPath(new URL("..", import.meta.url)), OUT = "contracts/research/source-inventory.v1.json";
const read = (path: string): Buffer => readFileSync(`${root}/${path}`);

export function publicInventory(): SourceInventory {
  const own = (dir: string, kind: "decision" | "source-evidence"): SourceRow[] => readdirSync(`${root}/${dir}`, { recursive: true }).map(String).filter((f) => /\.(md|json)$/.test(f)).sort()
    .map((f) => unanswered({ id: `model:${dir}/${f}`, class: kind, origin: "this repository, which states no license", revision: null, sha256: sha256(read(`${dir}/${f}`)), claims: null }));
  const lock = JSON.parse(read("contracts/product-lock.json").toString()) as { commit: string };
  return { schema: SOURCES_SCHEMA, project: "scenographist", fixture: false, rows: [
    ...exportRequest().files.map((f) => unanswered({ id: `research:${f.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, class: "research", origin: "research folder, not exported", revision: null, sha256: null, claims: null }, "not-accessible")),
    ...own("docs/decisions", "decision"), ...own("docs/evidence", "source-evidence"),
    unanswered({ id: "product:source", class: "product-source", origin: "product repository at the locked commit", revision: lock.commit, sha256: null, claims: null }),
  ] };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const text = `${JSON.stringify(publicInventory(), null, 1)}\n`;
  if (!process.argv.includes("--check")) writeFileSync(`${root}/${OUT}`, text);
  else if (read(OUT).toString() !== text) { console.error(`${OUT} is not up to date; run scripts/source-inventory.ts`); process.exitCode = 1; }
}
