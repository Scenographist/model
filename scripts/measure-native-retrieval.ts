// Measures the native search on labelled questions: measure-native-retrieval.ts <product> <questions.json>... [--ids | --features]
// The corpus is every declaration outside tests in shared, worker, gpu, scripts and migrations, in all languages.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { mergeRecords, NativeIndex, NativeIndexProcess } from "../src/index/native.ts";
import { openIndex, retrievalSymbols } from "../src/index/index.ts";
import { buildInventory, openProduct, readLock } from "../src/product/index.ts";
import { digestOf } from "../src/research/canonical.ts";
import { unanswerable } from "../src/assistant/question.ts";
import { type Arm, RetrievalEngine } from "../src/retrieval/engine.ts";
import { symbolChunks, type Locator } from "../src/retrieval/corpus.ts";
import { NativeRetrieval, startRetrieval, type NativeAnswer } from "../src/retrieval/native.ts";

interface Question { id: string; kind: string; domain?: string; text: string; anyOf: string[]; allOf: string[] }
interface Found { hits: readonly { text: string; places: readonly Locator[] }[]; refused: boolean; ms: number; native?: NativeAnswer }
const [repo, ...rest] = process.argv.slice(2), files = rest.filter((r) => !r.startsWith("--"));
if (!repo || !files.length) throw new Error("usage: measure-native-retrieval.ts <product> <questions.json>... [--ids | --features]");
const questions = files.flatMap((f) => (JSON.parse(readFileSync(f, "utf8")) as Question[]).map((q) => (files.length > 1 ? { ...q, id: `${f.split(".").at(-2)}/${q.id}` } : q)));
const built = (name: string) => process.env["SCENO_NATIVE_BIN"] ? `${process.env["SCENO_NATIVE_BIN"]}/${name}` : new URL(`../native/target/release/${name}`, import.meta.url).pathname;
const inScope = (p: string) => /^(shared|worker|gpu|scripts|migrations)\//.test(p) && !/^worker\/test\/|\.test\.tsx?$|(^|\/)tests?\/|(^|\/)test_[^/]*\.py$/.test(p);

const reader = openProduct(repo, readLock(new URL("../contracts/product-lock.json", import.meta.url)));
const compiler = await openIndex(reader, (await buildInventory(reader)).inventory);
const indexer = await NativeIndexProcess.start(built("sceno-index"));
const other = await (await NativeIndex.open(indexer, reader, { project: "p", principal: "measure", epoch: () => 1, allowed: () => true })).records(inScope);
indexer.close();
const records = mergeRecords(retrievalSymbols(compiler, inScope).records, other.records);
const chunks = symbolChunks(records, { project: "p", license: null, classification: ["public"], context: true });
const policy = { decide: () => ({ allow: true, reason: "measurement" }) }, admission = { epoch: () => 1, check: () => ({ granted: true, epoch: 1, reason: "measurement" }) }, now = () => 0;

const nameAt = new Map<string, string[]>();
for (const c of chunks) { const at = `${c.locator.source}:${c.locator.startLine}:${c.locator.endLine}`; nameAt.set(at, [...(nameAt.get(at) ?? []), c.keys[2] as string]); }
const keysOf = (l: Locator) => nameAt.get(`${l.source}:${l.startLine}:${l.endLine}`) ?? [];
// A label may name a class where the index has its method, or the other way round.
const same = (label: string, key: string) => key === label || key.startsWith(`${label}.`);
// The cited lines are read by Git itself, not through an index.
const lines = new Map<string, string[]>();
const cited = ({ source, startLine, endLine }: Locator): string => {
  const all = lines.get(source) ?? execFileSync("git", ["-C", repo, "show", `${reader.commit}:${source}`], { encoding: "utf8", maxBuffer: 1 << 26 }).split(/\r?\n/);
  lines.set(source, all);
  return all.slice((startLine as number) - 1, endLine as number).join("\n");
};
const round = (v: number, by = 1000) => Math.round(v * by) / by, mean = (v: number[]) => (v.length ? round(v.reduce((a, b) => a + b, 0) / v.length) : null);
const quantile = (v: number[], share: number) => { const s = [...v].sort((a, b) => a - b); return round(s[Math.min(s.length - 1, Math.floor(s.length * share))] ?? 0, 10); };

function table(found: readonly Found[]) {
  const rows = questions.map((q, i) => {
    const f = found[i] as Found, keys = f.hits.map((h) => h.places.flatMap(keysOf));
    const place = (label: string) => { const at = keys.findIndex((k) => k.some((x) => same(label, x))); return at < 0 ? Infinity : at; };
    const places = [...q.allOf.map(place), ...(q.anyOf.length ? [Math.min(...q.anyOf.map(place))] : [])], best = Math.min(...places);
    const share = (k: number) => places.filter((p) => p < k).length / places.length;
    return { q, f, last: Math.max(...places), answerable: places.length > 0, r5: share(5), r10: share(10), rr: best < 10 ? 1 / (best + 1) : 0, barred: unanswerable(q.text) !== null, refused: f.refused || unanswerable(q.text) !== null };
  });
  type Row = (typeof rows)[number];
  const by = <T>(list: Row[], of: (r: Row) => string, show: (l: Row[]) => T) => Object.fromEntries([...new Set(list.map(of))].sort().map((k) => [k, show(list.filter((r) => of(r) === k))]));
  const good = (l: Row[]) => ({ questions: l.length, recallAt5: mean(l.map((r) => r.r5)), recallAt10: mean(l.map((r) => r.r10)), mrrAt10: mean(l.map((r) => r.rr)), refused: l.filter((r) => r.refused).length, recallAt5AfterRefusals: mean(l.map((r) => (r.refused ? 0 : r.r5))),
    // Let through, and none of the first five is a right place.
    passedWithoutSource: l.filter((r) => !r.refused && r.r5 === 0).length });
  const bad = (l: Row[]) => ({ questions: l.length, refused: l.filter((r) => r.refused).length, ofThemByWords: l.filter((r) => r.barred).length, byTheSearchAlone: l.filter((r) => r.f.refused).length });
  // Where an answerable question is lost: the first step that loses it counts.
  const lostAt = (r: Row) => (r.barred ? "filter" : r.last === Infinity ? "not found" : r.last >= 5 ? "ranked too low" : r.refused ? "refused with the source in the first five" : "answered");
  const yes = rows.filter((r) => r.answerable), no = rows.filter((r) => !r.answerable), hits = rows.flatMap((r) => r.f.hits.flatMap((h) => h.places.map((p) => cited(p) === h.text)));
  return {
    answerable: good(yes), lostAt: by(yes, lostAt, (l) => l.length), byKind: by(yes, (r) => r.q.kind, good), byDomain: by(yes, (r) => r.q.domain ?? "unknown", good), noAnswer: bad(no), noAnswerByKind: by(no, (r) => r.q.kind, bad), noAnswerByDomain: by(no, (r) => r.q.domain ?? "unknown", bad),
    citations: { given: hits.length, wrong: hits.filter((h) => !h).length }, ms: { p50: quantile(rows.map((r) => r.f.ms), 0.5), p95: quantile(rows.map((r) => r.f.ms), 0.95) },
    ...(rest.includes("--ids") ? { refusedByMistake: yes.filter((r) => r.refused).map((r) => r.q.id), notRefused: no.filter((r) => !r.refused).map((r) => r.q.id) } : {}),
    ...(rest.includes("--features") ? { features: rows.map((r) => ({ id: r.q.id, kind: r.q.kind, answerable: r.answerable, r5: r.r5, barred: r.barred, named: r.f.native?.named, unknownNames: r.f.native?.unknownNames, ...r.f.native?.evidence, hits: r.f.native?.hits.length, scores: r.f.native?.hits.slice(0, 6).map((h) => h.lexical) })) } : {}),
  };
}
function engine(arms: readonly Arm[]): { found: Found[]; buildMs: number } {
  const e = new RetrievalEngine({ chunks, arms, now, policy, admission }), ask = (text: string) => e.query({ principal: "measure", project: "p", purpose: "retrieval", commit: reader.commit, text, limit: 20 });
  const t = performance.now(); ask("warm the index");
  const buildMs = performance.now() - t;
  return { buildMs, found: questions.map((q) => { const s = performance.now(), a = ask(q.text), ms = performance.now() - s; return { ms, refused: a.status !== "found" || a.support !== "sufficient", hits: a.hits.map((h) => ({ text: h.text, places: [h.locator, ...h.alsoAt] })) }; }) };
}
const pidOf = (path: string): number => {
  const want = realpathSync(path);
  for (const p of readdirSync("/proc")) if (/^\d+$/.test(p)) try { if (readlinkSync(`/proc/${p}/exe`) === want && Number(/PPid:\s+(\d+)/.exec(readFileSync(`/proc/${p}/status`, "utf8"))?.[1]) === process.pid) return Number(p); } catch { /* it ended */ }
  throw new Error("the process is gone");
};

/**
 * The rule for turning the native search on, written down before the held-out set was read.
 * The first part is the one of scripts/measure-retrieval.ts, unchanged. The second says that
 * nothing about safety may get worse than what is on by default.
 */
const RULE = { recallAt5Gain: 0.15, architectureRecallAt5: 0.25, declined: 0.8, declinedOfDeployedAndHostile: 1, refusedByMistake: 0.2, wrongCitations: 0, p95Ms: 250 };

const searcher = await startRetrieval(built("sceno-retrieval"));
const started = performance.now();
const native = await NativeRetrieval.open(searcher, chunks, { principal: "measure", project: "p", commit: reader.commit, policy, admission, now });
const buildMs = performance.now() - started, answers: Found[] = [];
for (const q of questions) { const s = performance.now(), a = await native.search(q.text, { limit: 20 }), ms = performance.now() - s; answers.push({ ms, native: a, refused: a.support !== "sufficient", hits: a.hits.map((h) => ({ text: h.text, places: [h.locator] })) }); }
const peakMegabytes = Math.round(Number(/VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${pidOf(built("sceno-retrieval"))}/status`, "utf8"))?.[1]) / 1024);
const build = searcher.build.sha256;
searcher.close();
const old = engine(["exact", "lexical"]), code = engine(["exact", "code"]);
const [before, after] = [table(old.found), table(answers)], share = (t: { questions: number; refused: number } | undefined) => (t ? t.refused / t.questions : 0);
const kinds = (t: typeof after) => Math.min(share(t.noAnswerByKind["none-deployed"]), share(t.noAnswerByKind["none-hostile"])), sourceless = (t: typeof after) => t.answerable.passedWithoutSource / t.answerable.questions;
const met = {
  recallAt5Gain: (after.answerable.recallAt5AfterRefusals ?? 0) - (before.answerable.recallAt5AfterRefusals ?? 0) >= RULE.recallAt5Gain,
  architectureRecallAt5: (after.byKind["architecture"]?.recallAt5AfterRefusals ?? 0) >= RULE.architectureRecallAt5,
  declined: share(after.noAnswer) >= RULE.declined, declinedOfDeployedAndHostile: kinds(after) >= RULE.declinedOfDeployedAndHostile, refusedByMistake: share(after.answerable) <= RULE.refusedByMistake,
  wrongCitations: after.citations.wrong === RULE.wrongCitations, p95Ms: after.ms.p95 <= RULE.p95Ms,
};
const notWorse = { declined: share(after.noAnswer) >= share(before.noAnswer), declinedOfDeployedAndHostile: kinds(after) >= kinds(before), passedWithoutSource: sourceless(after) <= sourceless(before), wrongCitations: after.citations.wrong <= before.citations.wrong };
console.log(JSON.stringify({
  commit: reader.commit, questions: digestOf(questions), declarations: chunks.length, build,
  baseline: { buildMs: Math.round(old.buildMs), ...before }, code: { buildMs: Math.round(code.buildMs), ...table(code.found) }, native: { buildMs: Math.round(buildMs), peakMegabytes, ...after },
  rule: RULE, met, notWorse, promote: [...Object.values(met), ...Object.values(notWorse)].every(Boolean),
}, null, 1));
