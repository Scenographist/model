// Measures one engine configuration on labelled queries. The labels name sources
// written by hand beside the queries, not taken from any ranking.
import type { Answer, Hit, Query } from "./engine.ts";

export interface LabelledQuery {
  id: string;
  domain: string;
  kind: "identifier" | "lexical" | "paraphrase" | "conflict" | "no-answer";
  text: string;
  /** Sources that answer it. Empty exactly when nothing does. */
  relevant: readonly string[];
}
export interface Metrics {
  queries: number;
  answerable: number;
  /** Means over answerable queries. Null when there are none. */
  recallAt5: number | null;
  mrrAt10: number | null;
  /** Returned hits whose cited place does not hold the returned text. */
  unsupportedCitations: number;
  hits: number;
  /** No-answer queries that were declined, and answerable ones that were declined by mistake. */
  abstainedCorrectly: number;
  unanswerable: number;
  abstainedWrongly: number;
}
export interface Evaluation { overall: Metrics; byDomain: Record<string, Metrics>; byKind: Record<string, Metrics>; latencyMs: { p50: number; p95: number } }

const round = (x: number): number => Math.round(x * 1e4) / 1e4;
const mean = (list: readonly number[]): number | null => (list.length ? round(list.reduce((a, b) => a + b, 0) / list.length) : null);
interface Outcome { q: LabelledQuery; sources: string[][]; bad: number }

function measure(outcomes: readonly Outcome[]): Metrics {
  const answerable = outcomes.filter((o) => o.q.relevant.length > 0), none = outcomes.filter((o) => o.q.relevant.length === 0);
  const recall = answerable.map(({ q, sources }) => { const top = new Set(sources.slice(0, 5).flat()); return q.relevant.filter((r) => top.has(r)).length / q.relevant.length; });
  const rank = answerable.map(({ q, sources }) => { const i = sources.slice(0, 10).findIndex((s) => s.some((x) => q.relevant.includes(x))); return i < 0 ? 0 : 1 / (i + 1); });
  return { queries: outcomes.length, answerable: answerable.length, recallAt5: mean(recall), mrrAt10: mean(rank),
    unsupportedCitations: outcomes.reduce((n, o) => n + o.bad, 0), hits: outcomes.reduce((n, o) => n + o.sources.length, 0),
    abstainedCorrectly: none.filter((o) => !o.sources.length).length, unanswerable: none.length, abstainedWrongly: answerable.filter((o) => !o.sources.length).length };
}

/** `supported` reads the cited place itself. It must not consult the engine or its chunks. */
export function evaluate(engine: { query(q: Query): Answer }, queries: readonly LabelledQuery[], scope: Omit<Query, "text" | "limit">, supported: (hit: Hit) => boolean): Evaluation {
  const times: number[] = [];
  const outcomes = queries.map((q): Outcome => {
    const start = performance.now();
    const { hits } = engine.query({ ...scope, text: q.text, limit: 10 });
    times.push(performance.now() - start);
    return { q, sources: hits.map((h) => [h.locator, ...h.alsoAt].map((l) => l.source)), bad: hits.filter((h) => !supported(h)).length };
  });
  const split = (key: (q: LabelledQuery) => string) => Object.fromEntries([...new Set(queries.map(key))].sort().map((k) => [k, measure(outcomes.filter((o) => key(o.q) === k))]));
  times.sort((a, b) => a - b);
  const at = (p: number) => round(times[Math.min(times.length - 1, Math.floor(p * times.length))] ?? 0);
  return { overall: measure(outcomes), byDomain: split((q) => q.domain), byKind: split((q) => q.kind), latencyMs: { p50: at(0.5), p95: at(0.95) } };
}
