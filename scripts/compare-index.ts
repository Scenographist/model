// Compares the index with the second reference list, which a separate author made with other parsers:
// compare-index.ts <product> <list.json> [--commit <sha>]. Prints counts and every kind of difference.
import { readFileSync } from "node:fs";
import { digestOf } from "../src/product/index.ts";
import { openIndex } from "../src/index/index.ts";
import { buildInventory, GitObjectReader, openProduct, readLock } from "../src/product/index.ts";

interface Row { language: string; path: string; name: string; kind: string; line: number; nameLine: number }
interface List { commit: string; files: { path: string; language: string; blob: string; status: string }[]; declarations: Row[]; members: { path: string; class: string; name: string; line: number }[] }
const [repo, file, flag, sha] = process.argv.slice(2);
if (!repo || !file || (flag !== undefined && (flag !== "--commit" || !sha))) throw new Error("usage: compare-index.ts <product> <list.json> [--commit <sha>]");
const list = JSON.parse(readFileSync(file, "utf8")) as List;
// Another commit is only read, for a decision about the pin. The lock itself stays what it is.
const reader = sha ? new GitObjectReader(repo, sha) : openProduct(repo, readLock(new URL("../contracts/product-lock.json", import.meta.url)));
if (list.commit !== reader.commit) throw new Error(`the list is for ${list.commit}`);
const index = await openIndex(reader, (await buildInventory(reader, undefined, reader)).inventory, reader);
const mine = new Map(index.inventory.files.map((f) => [f.path, f]));
const tally = (of: Iterable<string>) => { const m = new Map<string, number>(); for (const k of of) m.set(k, (m.get(k) ?? 0) + 1); return Object.fromEntries([...m].sort(([a], [b]) => (a < b ? -1 : 1))); };

const rows = new Map<string, Row[]>();
for (const d of list.declarations) rows.set(d.path, [...(rows.get(d.path) ?? []), d]);
const missing: (Row & { why: string })[] = [], extra: { path: string; name: string; kind: string }[] = [], otherLine: Row[] = [];
const languages: Record<string, { files: number; filesNotIndexed: number; reference: number; exact: number; otherLine: number; missing: number }> = {};
for (const f of list.files) {
  const l = languages[f.language] ??= { files: 0, filesNotIndexed: 0, reference: 0, exact: 0, otherLine: 0, missing: 0 }, asked = rows.get(f.path) ?? [], known = mine.get(f.path);
  l.files++; l.reference += asked.length;
  if (!known) { l.filesNotIndexed++; l.missing += asked.length; missing.push(...asked.map((d) => ({ ...d, why: "file not indexed" }))); continue; }
  if (known.blob !== f.blob) throw new Error(`another version of ${f.path}`);
  const left = known.interfaces.filter((d) => d.kind !== "method").map((d) => ({ ...d }));
  const take = (test: (d: (typeof left)[number]) => boolean) => { const i = left.findIndex(test); if (i < 0) return false; left.splice(i, 1); return true; };
  // Exact ones first, so a looser match cannot use them up.
  const rest = asked.filter((d) => { const hit = take((x) => x.name === d.name && (x.line === d.line || x.line === d.nameLine)); if (hit) l.exact++; return !hit; });
  for (const d of rest) if (take((x) => x.name === d.name)) { l.otherLine++; otherLine.push(d); } else { l.missing++; missing.push({ ...d, why: d.language === "sql" && !/(^|\/)migrations\//.test(d.path) ? "sql outside migrations" : "not listed" }); }
  extra.push(...left.map((d) => ({ path: f.path, name: d.name, kind: d.kind })));
}
// Every locator the index hands out is read back from Git.
let spans = 0, unresolved = 0, nameAbsent = 0; const keys = new Map<string, number>(), names = new Map<string, number>();
for (const s of index.symbols()) {
  keys.set(s.key, (keys.get(s.key) ?? 0) + 1); names.set(s.name, (names.get(s.name) ?? 0) + 1);
  for (const d of s.declarations) { spans++; try { if (!index.resolveSpan(d.span).includes((s.name.split(".").pop() as string))) nameAbsent++; } catch { unresolved++; } }
}
const share = <T extends { reference: number; exact: number }>(l: T) => ({ ...l, recall: Math.round((l.exact / l.reference) * 1e4) / 1e4 });
const all = Object.values(languages).reduce((a, b) => ({ files: a.files + b.files, filesNotIndexed: a.filesNotIndexed + b.filesNotIndexed, reference: a.reference + b.reference, exact: a.exact + b.exact, otherLine: a.otherLine + b.otherLine, missing: a.missing + b.missing }));
// `allListed` counts every script of the repository. `indexedFiles` leaves out files the product graph never reads.
const inside = Object.fromEntries(Object.entries(languages).map(([k, l]) => { const out = missing.filter((m) => m.language === k && m.why === "file not indexed").length; return [k, share({ ...l, reference: l.reference - out, missing: l.missing - out })]; }));
console.log(JSON.stringify({
  commit: index.commit, listDigest: digestOf(list), parserFailures: list.files.filter((f) => f.status === "parse-error").length,
  allListed: { ...Object.fromEntries(Object.entries(languages).map(([k, l]) => [k, share(l)])), all: share(all) }, indexedFiles: inside,
  missing: tally(missing.map((m) => `${m.language} ${m.why} ${m.kind}`)), extra: { total: extra.length, by: tally(extra.map((e) => e.kind)), examples: extra.slice(0, 12) }, otherLine: { total: otherLine.length, examples: otherLine.slice(0, 5).map((d) => `${d.path}:${d.line} ${d.name}`) },
  notListed: missing.filter((m) => m.why === "not listed" && m.kind !== "column").slice(0, 400).map((m) => `${m.path}:${m.line} ${m.name} ${m.kind}`),
  locators: { given: spans, unresolved, withoutTheirName: nameAbsent }, duplicateKeys: [...keys.values()].filter((n) => n > 1).length, namesInSeveralFiles: [...names.values()].filter((n) => n > 1).length,
}, null, 2));
