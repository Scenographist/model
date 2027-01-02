// A bounded chain of evidence (#327). Off: nothing imports it but its measurement.
//
//   question ─► its parts ─► search for each ─► typed links from the best hits ─► rights again ─► hits, each with its reason
//
// It asks the search it is given and invents nothing: a hit is a text that the search holds,
// with its own citation, and a hit found by a link names that link. What this caller may not
// read is left out without a word, and no path goes through it.
import { requireThat } from "../research/ports.ts";
import { tokens } from "./code-index.ts";
import { JUDGED, type NativeAnswer, type NativeRetrieval, type Reading } from "./native.ts";

/** One relation as its source states it: `uses`, `references`, `call`, or the type of an edge in a scene. */
export interface Link { readonly from: string; readonly kind: string; readonly to: string }
export interface Links { /** The commit or scene revision that they were read from. */ readonly version: string; of(id: string): readonly Link[] }

/** Links in both directions. What very many point at says nothing about any of them. */
export function linksFrom(edges: Iterable<Link>, version: string): Links {
  const by = new Map<string, Link[]>();
  for (const e of edges) {
    if (e.from === e.to) continue;
    for (const at of [e.from, e.to]) {
      const existing = by.get(at);
      if (existing) existing.push(e);
      else by.set(at, [e]);
    }
  }
  for (const adjacent of by.values()) adjacent.sort((a, b) => {
    const left = `${a.kind}\0${a.from}\0${a.to}`, right = `${b.kind}\0${b.from}\0${b.to}`;
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return { version, of: (id) => by.get(id) ?? [] };
}

export interface ChainLimits { /** Searches for parts of the question. */ readonly parts: number; readonly hops: number; /** Hits that links are followed from, at each hop. */ readonly seeds: number; /** A text with more links than this is not reached through them. */ readonly degree: number; /** Texts that are looked at in all. */ readonly texts: number }
export const LIMITS: ChainLimits = Object.freeze({ parts: 4, hops: 1, seeds: 10, degree: 30, texts: 400 });
const MOST: ChainLimits = { parts: 8, hops: 3, seeds: 50, degree: 200, texts: 2_000 };
/** What a part of the question and a link are worth beside the whole question. Set on the questions that were used before. */
const PART = 0.3, LINK = 0.1;

export interface ChainHit extends Reading {
  readonly rank: number; readonly named: boolean;
  /** `words`: the search found it for the whole question. `part`: for part number `part`. `link`: only by `path`, from a hit of the search to this one. */
  readonly why: { readonly by: "words" } | { readonly by: "part"; readonly part: number } | { readonly by: "link"; readonly path: readonly Link[] };
}
export interface ChainAnswer {
  /** The returned citations contain the hits judged sufficient for the question or for every recognized part. */
  readonly support: "sufficient" | "weak"; readonly evidenceComplete: boolean; readonly barred: NativeAnswer["barred"];
  readonly parts: readonly string[]; readonly hits: readonly ChainHit[]; /** A limit left something out. */ readonly cut: boolean;
}

const BREAK = /(?<=[.?!;])\s+|:\s+|,\s+(?:and|but|or|so|then)\s+|\s+(?:and|but)\s+(?=(?:what|how|where|which|when|who|why|does|do|is|are|can)\b)/i;
/** The sentences and clauses of a question that has several, each with two words that say something. */
export const partsOf = (question: string): string[] => {
  const parts = question.split(BREAK).map((s) => s.trim()).filter((s) => tokens(s).length >= 2);
  return parts.length > 1 ? parts : [];
};

export async function chain(search: Pick<NativeRetrieval, "search" | "read" | "still" | "of">, links: Links, question: string, { limit = 5, ...over }: Partial<ChainLimits> & { limit?: number } = {}): Promise<ChainAnswer> {
  const limits = { ...LIMITS, ...over };
  requireThat(Number.isSafeInteger(limit) && limit >= 1 && limit <= 200 && (Object.keys(MOST) as (keyof ChainLimits)[]).every((k) => Number.isSafeInteger(limits[k]) && limits[k] >= 0 && limits[k] <= MOST[k]), "invalid-limit");
  requireThat(links.version === search.of.commit, "stale-links");
  const whole = await search.search(question, { limit: 100 });
  const all = partsOf(question), parts = all.slice(0, limits.parts), asked: NativeAnswer[] = [];
  let cut = all.length > parts.length;
  const found = new Map<string, { score: number; named: boolean; why: ChainHit["why"] }>();
  const add = (id: string, score: number, why: ChainHit["why"], named = false): void => {
    const own = found.get(id);
    if (own) { own.score += score; return; }
    if (found.size >= limits.texts) { cut = true; return; }
    found.set(id, { score, named, why });
  };
  const take = (answer: NativeAnswer, worth: number, why: ChainHit["why"], whole: boolean): void => {
    const best = Math.max(...answer.hits.map((h) => h.lexical ?? 0)) || 1;
    for (const h of answer.hits) add(h.id, worth * (h.lexical ?? 0) / best, why, whole && h.named);
  };
  take(whole, 1, { by: "words" }, true);
  for (const [i, part] of parts.entries()) {
    const answer = await search.search(part, { limit: 30 });
    asked.push(answer);
    take(answer, PART, { by: "part", part: i }, false);
  }
  const order = () => [...found].sort(([a, x], [b, y]) => Number(y.named) - Number(x.named) || y.score - x.score || (a < b ? -1 : 1));
  let from = order().slice(0, limits.seeds).map(([id]) => id);
  const followed = new Set(from);
  // A text that this caller may not read counts for nothing: it leaves no gap, moves no weight and carries no path.
  function* near(id: string): Iterable<{ link: Link; to: string }> {
    for (const link of links.of(id)) {
      const to = link.from === id ? link.to : link.from;
      if (search.read(to) !== null) yield { link, to };
    }
  }
  const overDegree = (id: string): boolean => {
    let count = 0;
    for (const _ of near(id)) if (++count > limits.degree) return true;
    return false;
  };
  for (let hop = 0; hop < limits.hops && from.length; hop++) {
    await search.still();
    const gains = new Map<string, { score: number; link: Link; at: string }>();
    for (const id of from) {
      const own = found.get(id)!, out = [...near(id)];
      for (const { link, to } of out) {
        if (overDegree(to)) continue;
        const gain = LINK * own.score / Math.sqrt(1 + out.length), had = gains.get(to);
        gains.set(to, had ? { ...had, score: had.score + gain } : { score: gain, link, at: id });
      }
    }
    for (const [id, { score, link, at }] of gains) { const why = found.get(at)!.why; add(id, score, { by: "link", path: [...(why.by === "link" ? why.path : []), link] }); }
    from = [...gains.keys()].filter((id) => found.has(id) && !followed.has(id)).sort((a, b) => found.get(b)!.score - found.get(a)!.score || (a < b ? -1 : 1)).slice(0, limits.seeds);
    for (const id of from) followed.add(id);
  }
  // Everything is asked for once more when it leaves.
  await search.still();
  const hits = order().slice(0, limit).map(([id, { named, why }], i): ChainHit => ({ ...(search.read(id) ?? requireThat(false, "access-withdrawn") as never), rank: i + 1, named, why }));
  const delivered = new Set(hits.map((hit) => hit.id));
  const judged = all.length === 0 ? [whole] : asked;
  // Ranking the parts together can push the hits a verdict depended on out of the reply.
  const evidenceComplete = (all.length === 0 || !cut) && judged.every((answer) =>
    answer.hits.length > 0 && answer.hits.slice(0, JUDGED).every((hit) => delivered.has(hit.id)));
  const enough = evidenceComplete && judged.every((answer) => answer.support === "sufficient");
  const barred = whole.barred ?? asked.find((a) => a.barred)?.barred ?? null;
  return { support: barred === null && enough ? "sufficient" : "weak", evidenceComplete, barred, parts, hits, cut };
}
