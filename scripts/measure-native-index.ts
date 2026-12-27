// Measures the native index: measure-native-index.ts <product> [--commit <sha>] [--against <second list>] [--compiler]
// Coverage counts against the second reference list (tests/index/second-reference). --compiler also times the TypeScript index.
import { readFileSync } from "node:fs";
import { NativeIndex, NativeIndexProcess, type NativeSymbol } from "../src/index/native.ts";
import { openIndex } from "../src/index/index.ts";
import { buildInventory, digestOf, GitObjectReader, openProduct, readLock } from "../src/product/index.ts";

interface List { commit: string; declarations: { language: string; path: string; name: string; kind: string; line: number; nameLine: number }[] }
const [repo, ...rest] = process.argv.slice(2), option = (name: string) => { const i = rest.indexOf(name); return i < 0 ? undefined : rest[i + 1]; };
if (!repo) throw new Error("usage: measure-native-index.ts <product> [--commit <sha>] [--against <list.json>] [--compiler]");
const binary = process.env["SCENO_INDEX_BIN"] ?? new URL("../native/target/release/sceno-index", import.meta.url).pathname;
const sha = option("--commit"), open = () => (sha ? new GitObjectReader(repo, sha) : openProduct(repo, readLock(new URL("../contracts/product-lock.json", import.meta.url))));
const round = (n: number) => Math.round(n * 100) / 100, at = (v: number[], share: number) => round([...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * share))]!);
const rights = { project: "scenographist", principal: "measure", epoch: () => 1, allowed: () => true };
const peak = (pid: number | "self") => Number(/VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1]) / 1024;

// Reading from Git is left out of the time: both sides need it, and it says nothing about either.
const reader = open(), files = reader.entries.filter((e) => /\.(?:py|rs|sql|wgsl|json|toml|ya?ml)$/.test(e.path) && e.type === "blob" && e.mode !== "120000" && (e.bytes ?? 0) <= 1024 * 1024);
reader.prefetch(files.map((f) => f.path));
const cold: number[] = [], warm: number[] = [];
let native!: NativeIndexProcess, index!: NativeIndex;
for (let i = 0; i < 10; i++) {
  native?.close();
  native = await NativeIndexProcess.start(binary);
  let t = performance.now();
  await NativeIndex.open(native, reader, rights); cold.push(performance.now() - t);
  t = performance.now();
  index = await NativeIndex.open(native, reader, rights); warm.push(performance.now() - t);
}
const symbols = await index.symbols(), lookups: number[] = [], references: number[] = [];
let wrongPlace = 0;
for (const s of symbols) { try { index.textOf(s); } catch { wrongPlace++; } }
const probes = symbols.filter((s) => s.kind !== "key").filter((_, i) => i % 3 === 0);
for (const s of probes) {
  let t = performance.now(); await index.lookup(s.name); lookups.push(performance.now() - t);
  t = performance.now(); await index.references(s.id); references.push(performance.now() - t);
}
const bytes = files.reduce((n, f) => n + (f.bytes ?? 0), 0);
const out: Record<string, unknown> = {
  commit: reader.commit, build: native.build, machine: { cpus: (await import("node:os")).cpus()[0]?.model, node: process.version }, files: files.length, megabytes: round(bytes / 1e6), languages: index.languages,
  locators: { given: symbols.length, wrong: wrongPlace, idsTwice: symbols.length - new Set(symbols.map((s) => s.id)).size },
  ms: { cold: { p50: at(cold, 0.5), max: at(cold, 1) }, sameCommitAgain: { p50: at(warm, 0.5), max: at(warm, 1) }, lookup: { p50: at(lookups, 0.5), p95: at(lookups, 0.95), asked: lookups.length }, references: { p50: at(references, 0.5), p95: at(references, 0.95) } },
  megabytesPerSecond: round(bytes / 1e6 / (at(cold, 0.5) / 1000)), peakMegabytes: round(peak(await pidOf(binary))),
};
async function pidOf(path: string): Promise<number> {
  const { readdirSync, readlinkSync, realpathSync } = await import("node:fs"), want = realpathSync(path);
  for (const p of readdirSync("/proc")) if (/^\d+$/.test(p)) try { if (readlinkSync(`/proc/${p}/exe`) === want && Number(/PPid:\s+(\d+)/.exec(readFileSync(`/proc/${p}/status`, "utf8"))?.[1]) === process.pid && !/State:\s+Z/.test(readFileSync(`/proc/${p}/status`, "utf8"))) return Number(p); } catch { /* it ended, or it is somebody else's */ }
  throw new Error("the process is gone");
}

const against = option("--against");
if (against) {
  const list = JSON.parse(readFileSync(against, "utf8")) as List;
  if (list.commit !== reader.commit) throw new Error(`the list is for ${list.commit}`);
  const coverage: Record<string, unknown> = {};
  for (const language of ["python", "sql"]) {
    const wanted = list.declarations.filter((d) => d.language === language);
    // The list names what exists after all migrations, by its last name.
    const left = new Map<string, number>(), key = (path: string, name: string, line: number) => `${path}\0${name}\0${line}`;
    const mine = symbols.filter((s: NativeSymbol) => s.language === language && !s.dropped && !(language === "python" && s.name.includes(".")));
    for (const s of mine) { const k = key(s.path, s.renamedTo ?? s.name, s.nameLine); left.set(k, (left.get(k) ?? 0) + 1); }
    const take = (k: string) => { const n = left.get(k) ?? 0; if (n) left.set(k, n - 1); return n > 0; };
    const missing = wanted.filter((d) => !take(key(d.path, d.name, d.nameLine)) && !take(key(d.path, d.name, d.line)));
    const otherLine = missing.filter((d) => mine.some((s) => s.path === d.path && (s.renamedTo ?? s.name) === d.name));
    coverage[language] = { reference: wanted.length, sameLine: wanted.length - missing.length, otherLine: otherLine.length, missing: missing.length - otherLine.length, onlyHere: [...left.values()].reduce((a, b) => a + b, 0) - otherLine.length, recall: round((100 * (wanted.length - missing.length)) / wanted.length),
      examples: missing.filter((d) => !otherLine.includes(d)).slice(0, 10).map((d) => `${d.path}:${d.line} ${d.name}`) };
  }
  Object.assign(out, { list: digestOf(list), coverage });
}
native.close();
if (rest.includes("--compiler")) {
  const again = open(), before = peak("self"), t = performance.now();
  const compiler = await openIndex(again, (await buildInventory(again, undefined, again)).inventory, again);
  const ms = performance.now() - t, byLanguage: Record<string, number> = {};
  for (const s of compiler.symbols()) byLanguage[s.language] = (byLanguage[s.language] ?? 0) + s.declarations.length;
  out["compiler"] = { ms: Math.round(ms), peakMegabytes: Math.round(peak("self")), peakMegabytesBefore: Math.round(before), declarations: byLanguage };
}
console.log(JSON.stringify(out, null, 2));
