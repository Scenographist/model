// Measures the search over documents, workflows and settings: measure-sections.ts <product> <questions.json> [--ids]
// Questions: [{ id, kind, text, anyOf: [{ path, line }] }]. `anyOf` is empty when nothing answers it.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { unanswerable } from "../src/assistant/question.ts";
import { openIndex, sectionRecords } from "../src/index/index.ts";
import { buildInventory, openProduct, readLock } from "../src/product/index.ts";
import { digestOf } from "../src/research/canonical.ts";
import { sectionChunks } from "../src/retrieval/corpus.ts";
import { type Arm, type Hit, RetrievalEngine } from "../src/retrieval/engine.ts";

interface Question { id: string; kind: string; text: string; anyOf: { path: string; line: number }[] }
const [repo, file, ids] = process.argv.slice(2);
if (!repo || !file) throw new Error("usage: measure-sections.ts <product> <questions.json> [--ids]");
const questions = JSON.parse(readFileSync(file, "utf8")) as Question[];
const reader = openProduct(repo, readLock(new URL("../contracts/product-lock.json", import.meta.url)));
const { records, omitted } = sectionRecords(await openIndex(reader, (await buildInventory(reader)).inventory));
const scope = { project: "scenographist-public", license: null, classification: ["public" as const] }, chunks = sectionChunks(records, scope), bare = sectionChunks(records.map((r) => ({ ...r, header: "" })), scope);
/** Git reads the cited lines, not the index. */
const texts = new Map<string, string[]>();
const cited = ({ source, startLine, endLine }: Hit["locator"]): string => {
  const lines = texts.get(source) ?? execFileSync("git", ["-C", repo, "show", `${reader.commit}:${source}`], { encoding: "utf8", maxBuffer: 1 << 26 }).split(/\r?\n/);
  texts.set(source, lines);
  return lines.slice((startLine as number) - 1, endLine as number).join("\n");
};
const mean = (v: number[]) => (v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 1000) / 1000 : null);
/** Written before the questions were opened. It is the rule of the code search, without the kinds that only that one has. */
const RULE = { recallAt5Gain: 0.15, declined: 0.8, refusedByMistake: 0.2, wrongCitations: 0, p95Ms: 250 };

function measure(arms: readonly Arm[], from = chunks) {
  const engine = new RetrievalEngine({ chunks: from, arms, now: () => 0, policy: { decide: () => ({ allow: true, reason: "measurement" }) }, admission: { epoch: () => 1, check: () => ({ granted: true, epoch: 1, reason: "measurement" }) } });
  const ask = (text: string) => engine.query({ principal: "measure", project: "scenographist-public", purpose: "retrieval", commit: reader.commit, text, limit: 20, filter: { kind: "section" } });
  ask("warm the index");
  const rows = questions.map((q) => {
    const started = performance.now(), answer = ask(q.text), ms = performance.now() - started, { hits } = answer;
    const at = hits.findIndex((h) => [h.locator, ...h.alsoAt].some((l) => q.anyOf.some((a) => a.path === l.source && (l.startLine as number) <= a.line && a.line <= (l.endLine as number)))), place = at < 0 ? Infinity : at;
    return { q, ms, place, hits: hits.length, refused: unanswerable(q.text) !== null || answer.status !== "found" || answer.support !== "sufficient", wrong: hits.filter((h) => cited(h.locator) !== h.text).length };
  });
  const answerable = rows.filter((r) => r.q.anyOf.length), none = rows.filter((r) => !r.q.anyOf.length), ms = rows.map((r) => r.ms).sort((a, b) => a - b);
  const table = (list: typeof rows) => ({ questions: list.length, recallAt5: mean(list.map((r) => Number(r.place < 5))), recallAt10: mean(list.map((r) => Number(r.place < 10))), mrrAt10: mean(list.map((r) => (r.place < 10 ? 1 / (r.place + 1) : 0))), refused: list.filter((r) => r.refused).length, recallAt5AfterRefusals: mean(list.map((r) => Number(!r.refused && r.place < 5))) });
  return {
    all: table(answerable), byKind: Object.fromEntries([...new Set(answerable.map((r) => r.q.kind))].sort().map((k) => [k, table(answerable.filter((r) => r.q.kind === k))])),
    noAnswer: { questions: none.length, refused: none.filter((r) => r.refused).length }, citations: { given: rows.reduce((n, r) => n + r.hits, 0), wrong: rows.reduce((n, r) => n + r.wrong, 0) },
    ms: { p50: Math.round(ms[Math.floor(ms.length * 0.5)] as number), p95: Math.round(ms[Math.floor(ms.length * 0.95)] as number) },
    ...(ids === "--ids" ? { missedAt5: answerable.filter((r) => r.place >= 5).map((r) => r.q.id), refusedByMistake: answerable.filter((r) => r.refused).map((r) => r.q.id), notRefused: none.filter((r) => !r.refused).map((r) => r.q.id) } : {}),
  };
}
/** The first lines of a file stay as a help only while they find no less than a search without them. */
const words = measure(["exact", "lexical"]), withoutHeaders = measure(["exact", "code"], bare), code = measure(["exact", "code"]);
const met = {
  recallAt5Gain: (code.all.recallAt5AfterRefusals ?? 0) - (words.all.recallAt5AfterRefusals ?? 0) >= RULE.recallAt5Gain,
  declined: code.noAnswer.refused / code.noAnswer.questions >= RULE.declined, refusedByMistake: code.all.refused / code.all.questions <= RULE.refusedByMistake,
  wrongCitations: code.citations.wrong === RULE.wrongCitations, p95Ms: code.ms.p95 <= RULE.p95Ms,
};
console.log(JSON.stringify({ commit: reader.commit, questions: digestOf(questions), sections: chunks.length, files: new Set(records.map((r) => r.path)).size, omitted: omitted.length, words, withoutHeaders, code, rule: RULE, met, promote: Object.values(met).every(Boolean) }, null, 2));
