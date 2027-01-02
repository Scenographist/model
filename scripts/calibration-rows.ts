// What the searches find for labelled questions, as numbers (#327): calibration-rows.ts <product> <out.json> <questions.json>...
// Five arms see the same questions and declarations: the default of today, words, vectors, both, and the chain of src/retrieval/chain.ts.
// The output holds places, shares and times, and no text of a question or of the product. ml/…/retrieval/calibration.py reads it.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { unanswerable } from "../src/assistant/question.ts";
import { openIndex, retrievalSymbols } from "../src/index/index.ts";
import { mergeRecords, NativeIndex, NativeIndexProcess } from "../src/index/native.ts";
import { buildInventory, openProduct, readLock } from "../src/product/index.ts";
import { digestOf } from "../src/research/canonical.ts";
import { chain, linksFrom, type Link } from "../src/retrieval/chain.ts";
import { stem, tokens } from "../src/retrieval/code-index.ts";
import { symbolChunks } from "../src/retrieval/corpus.ts";
import { RetrievalEngine } from "../src/retrieval/engine.ts";
import { IDEAS } from "../src/retrieval/glossary.ts";
import { enough, JUDGED, NativeRetrieval, startRetrieval, worth, type NativeAnswer } from "../src/retrieval/native.ts";
import { built, inScope } from "./retrieval-corpus.ts";

interface Question { id: string; kind: string; domain?: string; text: string; anyOf: string[]; allOf: string[] }
const [repo, out, ...files] = process.argv.slice(2) as [string, string, ...string[]], python = process.env["SCENO_ML_PYTHON"], DEPTH = 100;
if (!files.length || !python) throw new Error("usage: SCENO_ML_PYTHON=<python of ml/> calibration-rows.ts <product> <out.json> <questions.json>...");
const round = (v: number, by = 1e4) => Math.round(v * by) / by;

// The declarations and every relation between two of them that a compiler or a parser has bound.
const reader = openProduct(repo, readLock(new URL("../contracts/product-lock.json", import.meta.url)));
const compiler = await openIndex(reader, (await buildInventory(reader)).inventory), indexer = await NativeIndexProcess.start(built("sceno-index"));
const native = await NativeIndex.open(indexer, reader, { project: "p", principal: "measure", epoch: () => 1, allowed: () => true });
const records = mergeRecords(retrievalSymbols(compiler, inScope).records, (await native.records(inScope)).records);
const chunks = symbolChunks(records, { project: "p", license: null, classification: ["public"], context: true });
const idOf = new Map(chunks.map((c) => [c.keys[2] as string, c.id])), nativeId = new Map((await native.symbols()).map((s) => [s.id, idOf.get(`${s.path}#${s.renamedTo ?? s.name}`)]));
const edges: Link[] = [], began = performance.now();
for (const c of chunks) if (/\.[cm]?[jt]sx?$/.test(c.locator.source)) for (const u of compiler.uses(c.keys[2] as string).uses) { const to = idOf.get(u.key); if (to) edges.push({ from: c.id, kind: "uses", to }); }
for (const path of new Set(records.map((r) => r.path))) if (!/\.[cm]?[jt]sx?$/.test(path)) for (const r of (await native.relations(path, 5_000)).relations) {
  const from = r.within && nativeId.get(r.within), to = r.status === "resolved" && r.symbol && nativeId.get(r.symbol);
  if (from && to) edges.push({ from, kind: r.kind, to });
}
const links = linksFrom(edges, reader.commit), linksMs = Math.round(performance.now() - began);
indexer.close();

const vectorsOf = (texts: string[]) => {
  const bytes = execFileSync(python, ["-s", "-m", "tests.retrieval.hash_vectors"], { cwd: new URL("../ml", import.meta.url), env: { ...process.env, PYTHONPATH: "src" }, input: JSON.stringify(texts), maxBuffer: 1 << 28 }), start = bytes.indexOf(10) + 1, size = (bytes.length - start) / 4 / texts.length;
  const all = new Float32Array(bytes.buffer.slice(bytes.byteOffset + start, bytes.byteOffset + bytes.length));
  return { encoder: bytes.toString("utf8", 0, start - 1), dimension: size, rows: texts.map((_, i) => all.subarray(i * size, (i + 1) * size)) };
};
const questions = files.flatMap((f) => (JSON.parse(readFileSync(f, "utf8")) as Question[]).map((q) => ({ ...q, set: f.split(".").at(-2) as string })));
const known = vectorsOf(chunks.map((c) => `${c.keys[0]}\n${c.context?.note ?? ""}\n${c.text}`)), asked = vectorsOf(questions.map((q) => q.text));
const usable = (v: Float32Array) => v.some((x) => x !== 0);
const of = new Map(chunks.flatMap((c, i) => (usable(known.rows[i]!) ? [[c.id, known.rows[i]!] as const] : [])));

const rights = { principal: "measure", project: "p", commit: reader.commit, policy: { decide: () => ({ allow: true, reason: "measurement" }) }, admission: { epoch: () => 1, check: () => ({ granted: true, epoch: 1, reason: "measurement" }) }, now: () => 0 };
const searcher = await startRetrieval(built("sceno-retrieval")), search = await NativeRetrieval.open(searcher, chunks, rights, { encoder: known.encoder, dimension: known.dimension, of });

const today = new RetrievalEngine({ chunks, arms: ["exact", "lexical"], now: () => 0, policy: rights.policy, admission: rights.admission }), ask = (text: string) => today.query({ principal: "measure", project: "p", purpose: "retrieval", commit: reader.commit, text, limit: 20 });
ask("warm the index");

// Labels, as scripts/measure-native-retrieval.ts reads them.
const at = new Map<string, string[]>(), placeOf = (l: { source: string; startLine: number | null; endLine: number | null }) => `${l.source}:${l.startLine}:${l.endLine}`;
for (const c of chunks) at.set(placeOf(c.locator), [...(at.get(placeOf(c.locator)) ?? []), c.keys[2] as string]);
const same = (label: string, key: string) => key === label || key.startsWith(`${label}.`) || (/\.sql#[^.]+$/.test(label) && key.startsWith(`${label.split("#")[0]}#`) && key.endsWith(`.${label.split("#")[1]}`));
const targets = (label: string) => chunks.filter((c) => at.get(placeOf(c.locator))!.some((k) => same(label, k)));
const stemsOf = new Map(chunks.map((c) => [c.id, new Set(tokens(`${c.keys[0]} ${c.locator.source} ${c.context?.note ?? ""} ${c.context?.header ?? ""} ${c.text}`).map(stem))]));
const near = new Map<string, Set<string>>();
for (const idea of IDEAS) { const s = idea.map(stem); for (const a of s) near.set(a, new Set([...(near.get(a) ?? []), ...s])); }
/** Steps over links from `from` to one of `goal`, or null if it takes more than three. */
const steps = (from: string[], goal: Set<string>): number | null => {
  let edge = from; const seen = new Set(from);
  for (let n = 0; n <= 3; n++) { if (edge.some((id) => goal.has(id))) return n; edge = [...new Set(edge.flatMap((id) => links.of(id).map((l) => (l.from === id ? l.to : l.from))))].filter((id) => !seen.has(id)); for (const id of edge) seen.add(id); }
  return null;
};

const rows = [];
for (const [i, q] of questions.entries()) {
  const timed = async <T>(work: () => Promise<T>): Promise<[T, number]> => { const from = performance.now(), got = await work(); return [got, round(performance.now() - from, 100)]; };
  const vector = asked.rows[i]!, both = usable(vector) ? { vector: { encoder: known.encoder, values: vector } } : {};
  const [words, wordsMs] = await timed(() => search.search(q.text, { limit: DEPTH })), [hybrid, hybridMs] = await timed(() => search.search(q.text, { limit: DEPTH, ...both }));
  const heard: NativeAnswer[] = [], listening = { of: search.of, read: search.read.bind(search), still: search.still.bind(search), search: async (...a: Parameters<typeof search.search>) => { const got = await search.search(...a); heard.push(got); return got; } };
  // Rank diagnostics use a deeper window than the citations an answer can actually use.
  const [linked, chainMs] = await timed(() => chain(listening, links, q.text, { limit: JUDGED }));
  const deepChain = await chain(search, links, q.text, { limit: DEPTH });
  const [semantic, semanticMs] = await timed(async () => [...of].map(([id, v]) => { let sum = 0; for (let j = 0; j < v.length; j++) sum += v[j]! * vector[j]!; return { id, cosine: sum }; }).sort((a, b) => b.cosine - a.cosine || (a.id < b.id ? -1 : 1)).slice(0, DEPTH));
  // This search joins equal texts and gives no IDs, so its hits are found by their places.
  const [usual, usualMs] = await timed(async () => ask(q.text)), shown = usual.hits.map((h) => new Set([h.locator, ...h.alsoAt].map(placeOf)));
  // All of a question's places, each a group of declarations of which one is enough.
  const groups = [...q.allOf.map((l) => targets(l)), ...(q.anyOf.length ? [q.anyOf.flatMap((l) => targets(l))] : [])].map((g) => new Set(g.map((c) => c.id)));
  const ranks = (hits: readonly { id: string }[]) => groups.map((g) => { const r = hits.findIndex((h) => g.has(h.id)); return r < 0 ? null : r + 1; });
  const stems = [...new Set(tokens(q.text).map(stem))], holds = (id: string) => stems.filter((s) => { const own = stemsOf.get(id)!; return own.has(s) || [...(near.get(s) ?? [])].some((x) => own.has(x)); }).length / (stems.length || 1);
  const [whole, ...parts] = heard as [NativeAnswer, ...NativeAnswer[]], first = words.hits.slice(0, 10).map((h) => h.id);
  rows.push({
    id: `${q.set}/${q.id}`, set: q.set, kind: q.kind, domain: q.domain ?? "unknown", barred: unanswerable(q.text), named: words.named, unknownNames: words.unknownNames, parts: parts.length,
    evidence: Object.fromEntries(Object.entries(words.evidence).map(([k, v]) => [k, round(v)])), differs: words.hits.slice(0, 5).some((h) => h.differs.length > 0),
    needs: groups.map((g) => ({ known: g.size > 0, words: round(Math.max(0, ...[...g].map(holds))), steps: steps(first, g) })),
    arms: {
      default: { ranks: groups.map((g) => { const r = shown.findIndex((s) => chunks.some((c) => g.has(c.id) && s.has(placeOf(c.locator)))); return r < 0 ? null : r + 1; }), confidence: null, accepted: usual.status === "found" && usual.support === "sufficient", ms: usualMs },
      lexical: { ranks: ranks(words.hits), confidence: round(worth(words)), accepted: enough(words), ms: wordsMs },
      semantic: { ranks: ranks(semantic), confidence: round(semantic[0]?.cosine ?? 0), accepted: null, ms: semanticMs },
      hybrid: { ranks: ranks(hybrid.hits), confidence: round(worth(hybrid)), accepted: enough(hybrid), ms: hybridMs },
      chain: { ranks: ranks(deepChain.hits), confidence: linked.evidenceComplete && linked.barred === null ? round(parts.length ? Math.min(...parts.map(worth)) : worth(whole)) : null, accepted: linked.support === "sufficient", ms: chainMs },
    },
  });
}
searcher.close();
writeFileSync(out, `${JSON.stringify({ schema: "sceno.model.retrieval-calibration-rows/v1", commit: reader.commit, encoder: { digest: known.encoder, evidence: "computed" }, declarations: chunks.length, links: edges.length, linksMs, questionsSha256: digestOf(questions.map(({ set: _, ...q }) => q)), sets: [...new Set(questions.map((q) => q.set))], rows }).replaceAll('{"id":', '\n{"id":')}\n`);
