// Measures code search on labelled questions: measure-retrieval.ts <product> <questions.json> [--ids]
// Questions: [{ id, kind, text, anyOf: ["path#name"], allOf: ["path#name"] }], both lists empty when nothing answers it.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { digestOf } from "../src/research/canonical.ts";
import { openIndex, retrievalSymbols } from "../src/index/index.ts";
import { buildInventory, openProduct, readLock } from "../src/product/index.ts";
import { type Arm, type Hit, RetrievalEngine } from "../src/retrieval/engine.ts";
import { symbolChunks } from "../src/retrieval/corpus.ts";

interface Question { id: string; kind: string; text: string; anyOf: string[]; allOf: string[] }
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

const result: Record<string, unknown> = {};
for (const [label, arms] of Object.entries({ before: ["exact", "lexical"], after: ["exact", "code"] } satisfies Record<string, Arm[]>)) {
  const engine = new RetrievalEngine({ chunks, arms, now: () => 0, policy: { decide: () => ({ allow: true, reason: "measurement" }) }, admission: { epoch: () => 1, check: () => ({ granted: true, epoch: 1, reason: "measurement" }) } });
  const rows = questions.map((q) => {
    const started = performance.now();
    const { hits } = engine.query({ principal: "measure", project: "scenographist-public", purpose: "retrieval", commit: reader.commit, text: q.text, limit: 20 });
    const ms = performance.now() - started, found = hits.map((h) => [h.locator, ...h.alsoAt].flatMap((l) => keyOf(l, h)));
    const place = (key: string) => { const i = found.findIndex((k) => k.includes(key)); return i < 0 ? Infinity : i; };
    const places = [...q.allOf.map(place), ...(q.anyOf.length ? [Math.min(...q.anyOf.map(place))] : [])];
    const at = (k: number) => places.filter((p) => p < k).length / places.length, best = Math.min(...places);
    return { q, ms, hits: hits.length, answerable: places.length > 0, r5: at(5), r20: at(20), rr: best < 10 ? 1 / (best + 1) : 0, wrongCitations: hits.filter((h) => cited(h) !== h.text).length };
  });
  const table = (list: typeof rows) => ({ questions: list.length, recallAt5: mean(list.map((r) => r.r5)), recallAt20: mean(list.map((r) => r.r20)), mrrAt10: mean(list.map((r) => r.rr)), nothingReturned: list.filter((r) => !r.hits).length });
  const answerable = rows.filter((r) => r.answerable), none = rows.filter((r) => !r.answerable);
  result[label] = {
    all: table(answerable), byKind: Object.fromEntries([...new Set(answerable.map((r) => r.q.kind))].map((k) => [k, table(answerable.filter((r) => r.q.kind === k))])),
    // A hit for a question that nothing answers is a wrong lead for whoever reads it next.
    noAnswer: { questions: none.length, declined: none.filter((r) => !r.hits).length }, citations: { given: rows.reduce((n, r) => n + r.hits, 0), wrong: rows.reduce((n, r) => n + r.wrongCitations, 0) },
    medianMs: Math.round(rows.map((r) => r.ms).sort((a, b) => a - b)[rows.length >> 1] as number),
    ...(ids === "--ids" ? { missedAt5: answerable.filter((r) => r.r5 < 1).map((r) => r.q.id) } : {}),
  };
}
console.log(JSON.stringify({ commit: reader.commit, questions: digestOf(questions), declarations: chunks.length, ...result }, null, 2));
