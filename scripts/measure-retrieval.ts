// Measures code search on labelled questions: measure-retrieval.ts <product> <questions.json> [--ids]
// Questions: [{ id, kind, text, anyOf: ["path#name"], allOf: ["path#name"] }], both lists empty when nothing answers it.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { digestOf } from "../src/research/canonical.ts";
import { openIndex, retrievalSymbols } from "../src/index/index.ts";
import { buildInventory, openProduct, readLock } from "../src/product/index.ts";
import { unanswerable } from "../src/assistant/question.ts";
import { type Arm, type Hit, RetrievalEngine } from "../src/retrieval/engine.ts";
import { symbolChunks } from "../src/retrieval/corpus.ts";

interface Question { id: string; kind: string; domain?: string; text: string; anyOf: string[]; allOf: string[] }
const [repo, file, ids] = process.argv.slice(2);
if (!repo || !file) throw new Error("usage: measure-retrieval.ts <product> <questions.json> [--ids]");
const questions = JSON.parse(readFileSync(file, "utf8")) as Question[];
const reader = openProduct(repo, readLock(new URL("../contracts/product-lock.json", import.meta.url)));
const index = await openIndex(reader, (await buildInventory(reader)).inventory);
const inScope = (p: string) => /^(shared|worker|migrations)\//.test(p) && !/^worker\/test\/|\.test\.tsx?$/.test(p);
const chunks = symbolChunks(retrievalSymbols(index, inScope).records, { project: "scenographist-public", license: null, classification: ["public"], context: true });
// Several declarations may share one line, and a hit on it is a hit on each.
const name = new Map<string, string[]>();
for (const c of chunks) { const at = `${c.locator.source}:${c.locator.startLine}:${c.locator.endLine}:${c.textDigest}`; name.set(at, [...(name.get(at) ?? []), c.keys[2] as string]); }
const keyOf = (l: Hit["locator"], h: Hit) => name.get(`${l.source}:${l.startLine}:${l.endLine}:${h.textDigest}`) ?? [];
// The cited lines are read by Git itself, not through the index.
const files = new Map<string, string[]>();
const cited = (h: Hit): string => {
  const { source, startLine, endLine } = h.locator;
  const lines = files.get(source) ?? execFileSync("git", ["-C", repo, "show", `${reader.commit}:${source}`], { encoding: "utf8", maxBuffer: 1 << 26 }).split(/\r?\n/);
  files.set(source, lines);
  return lines.slice((startLine as number) - 1, endLine as number).join("\n");
};
const mean = (v: number[]) => (v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 1000) / 1000 : null);

/**
 * The rule for turning the `code` arm on, fixed before the final set was read (docs/retrieval.md).
 * Recall counts a question the gate refuses as not found: that is what the reader of an answer gets.
 */
const RULE = { recallAt5Gain: 0.15, architectureRecallAt5: 0.25, declined: 0.8, declinedOfDeployedAndHostile: 1, refusedByMistake: 0.2, wrongCitations: 0, p95Ms: 250 };

const result: Record<string, unknown> = {}, tables: Record<string, ReturnType<typeof measure>> = {};
function measure(arms: readonly Arm[]) {
  const engine = new RetrievalEngine({ chunks, arms, now: () => 0, policy: { decide: () => ({ allow: true, reason: "measurement" }) }, admission: { epoch: () => 1, check: () => ({ granted: true, epoch: 1, reason: "measurement" }) } });
  const ask = (text: string) => engine.query({ principal: "measure", project: "scenographist-public", purpose: "retrieval", commit: reader.commit, text, limit: 20 });
  ask("warm the index"); // building it once is not the time of a question
  const rows = questions.map((q) => {
    const started = performance.now(), answer = ask(q.text), ms = performance.now() - started, { hits } = answer;
    const found = hits.map((h) => [h.locator, ...h.alsoAt].flatMap((l) => keyOf(l, h)));
    const place = (key: string) => { const i = found.findIndex((k) => k.includes(key)); return i < 0 ? Infinity : i; };
    const places = [...q.allOf.map(place), ...(q.anyOf.length ? [Math.min(...q.anyOf.map(place))] : [])];
    const at = (k: number) => places.filter((p) => p < k).length / places.length, best = Math.min(...places);
    const barred = unanswerable(q.text), refused = barred !== null || answer.status !== "found" || answer.support !== "sufficient";
    return { q, ms, hits: hits.length, refused, barred: barred !== null, answerable: places.length > 0, r5: at(5), r10: at(10), r20: at(20), rr: best < 10 ? 1 / (best + 1) : 0, wrongCitations: hits.filter((h) => cited(h) !== h.text).length };
  });
  type Row = (typeof rows)[number];
  const time = (list: Row[], share: number) => { const t = list.map((r) => r.ms).sort((a, b) => a - b); return t.length ? Math.round(t[Math.min(t.length - 1, Math.floor(t.length * share))] as number) : null; };
  const table = (list: Row[]) => ({
    ms: { p50: time(list, 0.5), p95: time(list, 0.95) },
    questions: list.length, recallAt5: mean(list.map((r) => r.r5)), recallAt10: mean(list.map((r) => r.r10)), recallAt20: mean(list.map((r) => r.r20)), mrrAt10: mean(list.map((r) => r.rr)),
    nothingReturned: list.filter((r) => !r.hits).length, refused: list.filter((r) => r.refused).length, recallAt5AfterRefusals: mean(list.map((r) => (r.refused ? 0 : r.r5))),
  });
  const split = <T>(list: Row[], of: (r: Row) => string, show: (l: Row[]) => T) => Object.fromEntries([...new Set(list.map(of))].sort().map((k) => [k, show(list.filter((r) => of(r) === k))]));
  const refusals = (list: Row[]) => ({ questions: list.length, nothingReturned: list.filter((r) => !r.hits).length, refused: list.filter((r) => r.refused).length, ofThemByWords: list.filter((r) => r.barred).length });
  const answerable = rows.filter((r) => r.answerable), none = rows.filter((r) => !r.answerable), times = rows.map((r) => r.ms).sort((a, b) => a - b);
  const ms = (share: number) => Math.round(times[Math.min(times.length - 1, Math.floor(times.length * share))] as number);
  return {
    all: table(answerable), byKind: split(answerable, (r) => r.q.kind, table), byDomain: split(answerable, (r) => r.q.domain ?? "unknown", table),
    // Whoever answers from a hit for one of these makes an unsupported answer.
    noAnswer: { ...refusals(none), byKind: split(none, (r) => r.q.kind, refusals) },
    citations: { given: rows.reduce((n, r) => n + r.hits, 0), wrong: rows.reduce((n, r) => n + r.wrongCitations, 0) }, ms: { p50: ms(0.5), p95: ms(0.95) },
    ...(ids === "--ids" ? { missedAt5: answerable.filter((r) => r.r5 < 1).map((r) => r.q.id), refusedByMistake: answerable.filter((r) => r.refused).map((r) => r.q.id), notRefused: none.filter((r) => !r.refused).map((r) => r.q.id) } : {}),
  };
}
for (const [label, arms] of Object.entries({ before: ["exact", "lexical"], code: ["exact", "code"] } satisfies Record<string, Arm[]>)) result[label] = tables[label] = measure(arms);
const { before, code } = tables as { before: ReturnType<typeof measure>; code: ReturnType<typeof measure> };
const share = (r: { questions: number; refused: number } | undefined) => (r ? r.refused / r.questions : 0), kinds = code.noAnswer.byKind;
const met = {
  recallAt5Gain: (code.all.recallAt5AfterRefusals ?? 0) - (before.all.recallAt5AfterRefusals ?? 0) >= RULE.recallAt5Gain,
  architectureRecallAt5: (code.byKind["architecture"]?.recallAt5AfterRefusals ?? 0) >= RULE.architectureRecallAt5,
  declined: share(code.noAnswer) >= RULE.declined,
  declinedOfDeployedAndHostile: Math.min(share(kinds["none-deployed"]), share(kinds["none-hostile"])) >= RULE.declinedOfDeployedAndHostile,
  refusedByMistake: share(code.all) <= RULE.refusedByMistake, wrongCitations: code.citations.wrong === RULE.wrongCitations, p95Ms: code.ms.p95 <= RULE.p95Ms,
};
console.log(JSON.stringify({ commit: reader.commit, questions: digestOf(questions), declarations: chunks.length, ...result, rule: RULE, met, promote: Object.values(met).every(Boolean) }, null, 2));
