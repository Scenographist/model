// Measures the native index: measure-native-index.ts <product> [--commit <sha>] [--before <sha>] [--against <second list>] [--links <out.json>] [--compiler] [--calls]
// Coverage counts against the second reference list (tests/index/second-reference). --compiler also times the TypeScript index.
// --links also reads the strings of TypeScript, times that apart, and writes every relation for tests/index/second-reference/links.py.
// --before opens an older commit first and times the step from there.
import { readFileSync, writeFileSync } from "node:fs";
import { MAX_NATIVE_SOURCE_BYTES, nativeSourceFiles, NativeIndex, NativeIndexProcess, type NativeSymbol } from "../src/index/native.ts";
import { openIndex } from "../src/index/index.ts";
import { SCRIPT } from "../src/index/script-texts.ts";
import { buildInventory, digestOf, GitObjectReader, openProduct, readLock } from "../src/product/index.ts";
import { runGit } from "../src/product/git-objects.ts";

interface List { commit: string; declarations: { language: string; path: string; name: string; kind: string; line: number; nameLine: number }[] }
const [repo, ...rest] = process.argv.slice(2), option = (name: string) => { const i = rest.indexOf(name); return i < 0 ? undefined : rest[i + 1]; };
if (!repo) throw new Error("usage: measure-native-index.ts <product> [--commit <sha>] [--before <sha>] [--against <list.json>] [--links <out.json>] [--compiler] [--calls]");
const binary = process.env["SCENO_INDEX_BIN"] ?? new URL("../native/target/release/sceno-index", import.meta.url).pathname;
const sha = option("--commit"), open = () => (sha ? new GitObjectReader(repo, sha) : openProduct(repo, readLock(new URL("../contracts/product-lock.json", import.meta.url))));
const round = (n: number) => Math.round(n * 100) / 100, at = (v: number[], share: number) => round([...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * share))]!);
const rights = { project: "scenographist", principal: "measure", epoch: () => 1, allowed: () => true };
const peak = (pid: number | "self") => Number(/VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1]) / 1024;

// Reading from Git is left out of the time: both sides need it, and it says nothing about either.
const reader = open(), allFiles = nativeSourceFiles(reader.entries);
const readable = ({ bytes }: { bytes: number | null }): boolean => (bytes ?? 0) <= MAX_NATIVE_SOURCE_BYTES;
const files = allFiles.filter(readable);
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
  commit: reader.commit, build: native.build, machine: { cpus: (await import("node:os")).cpus()[0]?.model, node: process.version }, files: files.length, oversizeFiles: allFiles.length - files.length, megabytes: round(bytes / 1e6), languages: index.languages,
  locators: { given: symbols.length, wrong: wrongPlace, idsTwice: symbols.length - new Set(symbols.map((s) => s.id)).size },
  ms: { cold: { p50: at(cold, 0.5), max: at(cold, 1) }, sameCommitAgain: { p50: at(warm, 0.5), max: at(warm, 1) }, lookup: { p50: at(lookups, 0.5), p95: at(lookups, 0.95), asked: lookups.length }, references: { p50: at(references, 0.5), p95: at(references, 0.95) } },
  megabytesPerSecond: round(bytes / 1e6 / (at(cold, 0.5) / 1000)), peakMegabytes: round(peak(await pidOf(binary))),
};
async function pidOf(path: string): Promise<number> {
  const { readdirSync, readlinkSync, realpathSync } = await import("node:fs"), want = realpathSync(path);
  for (const p of readdirSync("/proc")) if (/^\d+$/.test(p)) try { if (readlinkSync(`/proc/${p}/exe`) === want && Number(/PPid:\s+(\d+)/.exec(readFileSync(`/proc/${p}/status`, "utf8"))?.[1]) === process.pid && !/State:\s+Z/.test(readFileSync(`/proc/${p}/status`, "utf8"))) return Number(p); } catch { /* it ended, or it is somebody else's */ }
  throw new Error("the process is gone");
}

if (rest.includes("--calls")) {
  const occurrences = new Map<string, number>();
  const keyOf = (path: string, name: string) => `${path}\0${name}`;
  for (const { path, name } of symbols) {
    for (const key of new Set([keyOf(path, name), keyOf(path, name.split(".").at(-1)!)])) {
      occurrences.set(key, (occurrences.get(key) ?? 0) + 1);
    }
  }
  const roots = symbols.filter((s) => s.language === "python" && s.kind === "function" && occurrences.get(keyOf(s.path, s.name)) === 1)
    .filter((_, i) => i % 5 === 0);
  const files = new Map<string, { blob: string; lines: string[] }>();
  const timings = {}, depth = 3;
  for (const direction of ["callers", "callees"] as const) {
    const times: number[] = [];
    let citations = 0, wrong = 0, truncated = 0, nonempty = 0;
    for (const { name, path } of roots) {
      const time = performance.now(), graph = await index.callGraph(name, { commit: reader.commit, path, direction, depth });
      times.push(performance.now() - time);
      if (graph.truncated) truncated++;
      if (graph.sites.length) nonempty++;
      for (const { source } of graph.sites) {
        let file = files.get(source.path);
        if (!file) {
          const spec = `${reader.commit}:${source.path}`;
          const git = (...args: string[]) => runGit(reader.repo, args).toString("utf8");
          file = { blob: git("rev-parse", spec).trim(), lines: git("show", spec).split(/\r?\n/) };
          files.set(source.path, file);
        }
        citations++;
        if (source.commit !== reader.commit || file.blob !== source.blob || index.quote(source) !== file.lines[source.startLine - 1]) wrong++;
      }
    }
    Object.assign(timings, { [direction]: { p50: at(times, 0.5), p95: at(times, 0.95), nonempty, truncated, citations, wrong } });
  }
  if (!roots.length) throw new Error("the selected revision has no unambiguous Python call roots");
  out["callGraph"] = { depth, roots: roots.length, ms: timings, memoryMiB: { adapterPeak: round(peak("self")), workerPeak: round(peak(await pidOf(binary))) } };
}

// So that the next one is the only one that runs.
native.close();
const older = option("--before");
if (older) {
  const earlier = new GitObjectReader(repo, older), before: number[] = [];
  earlier.prefetch(nativeSourceFiles(earlier.entries).filter(readable).map((e) => e.path));
  let sent = 0;
  for (let i = 0; i < 10; i++) {
    const fresh = await NativeIndexProcess.start(binary);
    await NativeIndex.open(fresh, earlier, rights);
    const t = performance.now(), next = await NativeIndex.open(fresh, reader, rights);
    before.push(performance.now() - t); sent = next.sent;
    fresh.close();
  }
  Object.assign(out, { incremental: { before: older, filesSent: sent, ms: { p50: at(before, 0.5), max: at(before, 1) } } });
}
const links = option("--links");
if (links) {
  const scripts = nativeSourceFiles(reader.entries, true).filter((e) => SCRIPT.test(e.path) && readable(e));
  reader.prefetch(scripts.map((e) => e.path));
  const first: number[] = [], again: number[] = [], one: number[] = [], tests: number[] = [];
  let whole!: NativeIndex, own!: NativeIndexProcess;
  for (let i = 0; i < 5; i++) {
    own?.close();
    own = await NativeIndexProcess.start(binary);
    let t = performance.now();
    await NativeIndex.open(own, reader, rights, { scripts: true }); first.push(performance.now() - t);
    t = performance.now();
    whole = await NativeIndex.open(own, reader, rights, { scripts: true }); again.push(performance.now() - t);
  }
  const all = await whole.symbols(), relations: Record<string, unknown>[] = [], cut: string[] = [];
  for (const s of all.filter((s) => s.kind !== "key").filter((_, i) => i % 3 === 0)) {
    let t = performance.now(); await whole.lookup(s.name); one.push(performance.now() - t);
    t = performance.now(); await whole.tests(s.id); tests.push(performance.now() - t);
  }
  for (const f of [...files, ...scripts]) {
    const { relations: rows, truncated } = await whole.relations(f.path);
    if (truncated) cut.push(f.path);
    for (const r of rows) relations.push({ ...r, path: f.path, target: r.path, anywhere: (r.kind === "path" || r.kind === "starts") && !/^\.\.?\//.test(r.module ?? "") });
  }
  const kinds: Record<string, number> = {};
  for (const r of relations) { const k = `${r["kind"]} ${r["status"]}`; kinds[k] = (kinds[k] ?? 0) + 1; }
  writeFileSync(links, JSON.stringify({ commit: reader.commit, symbols: all, relations }));
  Object.assign(out, { withScripts: { files: scripts.length, megabytes: round(scripts.reduce((n, f) => n + (f.bytes ?? 0), 0) / 1e6), script: whole.languages["script"], relations: Object.fromEntries(Object.entries(kinds).sort()), cut,
    ms: { cold: { p50: at(first, 0.5), max: at(first, 1) }, sameCommitAgain: { p50: at(again, 0.5), max: at(again, 1) }, lookup: { p50: at(one, 0.5), p95: at(one, 0.95) }, tests: { p50: at(tests, 0.5), p95: at(tests, 0.95) } }, peakMegabytes: round(peak(await pidOf(binary))) } });
  own.close();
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
    // For a renamed table the list gives the line of the rename. `renamedAt` has to say the same one.
    const atRename = missing.filter((d) => mine.some((s) => s.renamedTo === d.name && s.renamedAt?.path === d.path && [d.nameLine, d.line].includes(s.renamedAt.line)));
    const otherLine = missing.filter((d) => !atRename.includes(d) && mine.some((s) => s.path === d.path && (s.renamedTo ?? s.name) === d.name));
    coverage[language] = { reference: wanted.length, sameLine: wanted.length - missing.length, atRename: atRename.length, otherLine: otherLine.length, missing: missing.length - atRename.length - otherLine.length, onlyHere: [...left.values()].reduce((a, b) => a + b, 0) - otherLine.length - atRename.length, recall: round((100 * (wanted.length - missing.length + atRename.length)) / wanted.length),
      examples: missing.filter((d) => !otherLine.includes(d) && !atRename.includes(d)).slice(0, 10).map((d) => `${d.path}:${d.line} ${d.name}`) };
  }
  Object.assign(out, { list: digestOf(list), coverage });
}
if (rest.includes("--compiler")) {
  const again = open(), before = peak("self"), t = performance.now();
  const compiler = await openIndex(again, (await buildInventory(again, undefined, again)).inventory, again);
  const ms = performance.now() - t, byLanguage: Record<string, number> = {};
  for (const s of compiler.symbols()) byLanguage[s.language] = (byLanguage[s.language] ?? 0) + s.declarations.length;
  const times: number[] = [];
  let exact = 0, ambiguous = 0;
  for (const { name } of probes) {
    const time = performance.now(), result = compiler.lookup({ name });
    times.push(performance.now() - time);
    if (result.status === "found") exact++;
    if (result.status === "ambiguous") ambiguous++;
  }
  out["compiler"] = { ms: Math.round(ms), peakMegabytes: Math.round(peak("self")), peakMegabytesBefore: Math.round(before), declarations: byLanguage,
    lookup: { p50: at(times, 0.5), p95: at(times, 0.95), asked: times.length, exact, ambiguous } };
}
console.log(JSON.stringify(out, null, 2));
