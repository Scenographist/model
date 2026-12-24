// Interchangeable local parts of the search: exact keys, SQLite FTS5 (BM25),
// vectors and reranking. Each sees only the chunks it is given, and the engine
// gives it only authorised ones: BM25 statistics over a wider set would let a
// denied document change visible ranks.
import { DatabaseSync } from "node:sqlite";
import { byText } from "../research/canonical.ts";
import { requireThat } from "../research/ports.ts";
import type { Chunk } from "./corpus.ts";

/** Chunk IDs, best first. */
export type Ranking = readonly string[];

/** Words of a query or text, with camelCase, snake_case and paths also split into parts. */
export function words(text: string): string[] {
  const out = new Set<string>();
  for (const token of text.normalize("NFKC").match(/[\p{L}\p{N}_$]+/gu) ?? []) {
    out.add(token.toLowerCase());
    for (const part of token.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2").split(/[\s_$]+/)) if (part.length > 1) out.add(part.toLowerCase());
  }
  return [...out];
}
const STOP = new Set("a an and are as at be by do does for from how in is it of on or that the this to was what when where which who why with".split(" "));
export const contentWords = (text: string): string[] => words(text).filter((word) => !STOP.has(word));

/** Keys named in the query, spelled exactly. A whole-query match comes first, then longer keys. */
export function exactRanking(chunks: readonly Chunk[], query: string): string[] {
  const text = query.trim();
  const tokens = new Set(text.split(/[\s,;()"'`<>[\]{}]+/).map((t) => t.replace(/[.?!:]+$/, "")).filter((t) => t !== ""));
  const found: [string, number][] = [];
  for (const chunk of chunks) {
    // One bare lower-case word is ordinary prose ("scale", "grid"). It names a symbol only when it is the whole query.
    const hits = chunk.keys.filter((key) => key === text || (tokens.has(key) && !/^[a-z]+$/.test(key)));
    if (hits.length) found.push([chunk.id, hits.includes(text) ? Infinity : Math.max(...hits.map((key) => key.length))]);
  }
  return found.sort((a, b) => (a[1] === b[1] ? byText(a[0], b[0]) : b[1] - a[1])).map(([id]) => id);
}

export class LexicalIndex {
  #db: DatabaseSync;
  constructor(chunks: readonly Chunk[]) {
    this.#db = new DatabaseSync(":memory:");
    this.#db.exec("CREATE VIRTUAL TABLE chunk USING fts5(id UNINDEXED, keys, body, tokenize = 'porter unicode61')");
    const insert = this.#db.prepare("INSERT INTO chunk(id, keys, body) VALUES (?, ?, ?)");
    // Fixed insertion order, so equal scores break the same way on every run.
    for (const c of [...chunks].sort((a, b) => byText(a.id, b.id))) insert.run(c.id, words(c.keys.join(" ")).join(" "), words(c.text).join(" "));
  }
  search(query: string, limit: number): string[] {
    // Every term is quoted: query text can never become FTS5 syntax.
    const terms = contentWords(query).slice(0, 64).map((word) => `"${word.replaceAll('"', '""')}"`);
    if (!terms.length) return [];
    return this.#db.prepare("SELECT id FROM chunk WHERE chunk MATCH ? ORDER BY bm25(chunk, 0, 2, 1), id LIMIT ?").all(terms.join(" OR "), limit).map((row) => row.id as string);
  }
  close(): void { this.#db.close(); }
}

export interface Embedder {
  /** Name and version of the exact artifact. Part of every cache key. */
  version: string;
  dimensions: number;
  /** Digest admission is asked about, or null for the built-in fake, which is no model. */
  artifactDigest: string | null;
  embed(text: string): Float32Array;
}
/** Deterministic letter-trigram hashing. It exercises the vector path and carries no meaning. */
export const fakeEmbedder = (dimensions = 256): Embedder => ({
  version: `fake-trigram-${dimensions}/1`, dimensions, artifactDigest: null,
  embed(text) {
    const v = new Float32Array(dimensions);
    for (const word of contentWords(text)) for (let i = 0, s = ` ${word} `; i + 3 <= s.length; i++) {
      let h = 2166136261;
      for (const c of s.slice(i, i + 3)) h = Math.imul(h ^ (c.codePointAt(0) as number), 16777619) >>> 0;
      const at = h % dimensions;
      v[at] = (v[at] as number) + 1;
    }
    return v;
  },
});

const norm = (v: Float32Array): number => Math.hypot(...v);
export class VectorIndex {
  #embedder: Embedder;
  #rows: { id: string; v: Float32Array; n: number }[] = [];
  constructor(chunks: readonly Chunk[], embedder: Embedder) {
    this.#embedder = embedder;
    for (const c of chunks) {
      const v = this.#embed(c.text), n = norm(v);
      // An empty vector has no direction. Such a chunk stays findable by the other arms.
      if (n > 0) this.#rows.push({ id: c.id, v, n });
    }
  }
  #embed(text: string): Float32Array {
    const v = this.#embedder.embed(text);
    requireThat(v.length === this.#embedder.dimensions && v.every(Number.isFinite), "embedding-dimensions");
    return v;
  }
  search(query: string, limit: number, minimum: number): string[] {
    const q = this.#embed(query), n = norm(q);
    if (n === 0) return [];
    return this.#rows.map((row) => ({ id: row.id, score: row.v.reduce((sum, x, i) => sum + x * (q[i] as number), 0) / (row.n * n) }))
      .filter((row) => row.score >= minimum).sort((a, b) => b.score - a.score || byText(a.id, b.id)).slice(0, limit).map((row) => row.id);
  }
}

export const RRF_K = 60;
/** Reciprocal rank fusion: the sum over rankings of 1 / (k + rank), ranks from 1. */
export function fusionScores(rankings: readonly Ranking[], k = RRF_K): Map<string, number> {
  const score = new Map<string, number>();
  for (const ranking of rankings) ranking.forEach((id, i) => score.set(id, (score.get(id) ?? 0) + 1 / (k + i + 1)));
  return score;
}
export const fuse = (rankings: readonly Ranking[], k = RRF_K): string[] =>
  [...fusionScores(rankings, k)].sort((a, b) => b[1] - a[1] || byText(a[0], b[0])).map(([id]) => id);

export interface Reranker { version: string; artifactDigest: string | null; order(query: string, chunks: readonly Chunk[]): Ranking }
/** Orders by the share of query words a chunk holds. A stand-in for a model, with no artifact behind it. */
export const coverageReranker: Reranker = {
  version: "coverage/1", artifactDigest: null,
  order(query, chunks) {
    const wanted = contentWords(query);
    const share = (c: Chunk) => { const held = new Set(words(`${c.keys.join(" ")} ${c.text}`)); return wanted.filter((w) => held.has(w)).length; };
    return chunks.map((c, i) => ({ id: c.id, i, s: share(c) })).sort((a, b) => b.s - a.s || a.i - b.i).map((x) => x.id);
  },
};
