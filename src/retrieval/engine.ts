// Search over approved chunks (#10).
//
//   authorise -> rank -> fuse -> authorise again -> return
//
// Nothing reaches an index, a statistic or a cache before it is authorised for
// this principal, project and purpose. The answer to "nothing found" and "found
// but not allowed" is the same object, so a denial cannot be told from an absence.
import { deepFreeze } from "../policy/digest.ts";
import { byText, digestOf } from "../research/canonical.ts";
import { admitted, allowed, requireThat, type AdmissionPort, type PolicyPort, type Purpose } from "../research/ports.ts";
import { CodeIndex } from "./code-index.ts";
import { LexicalIndex, VectorIndex, contentWords, exactRanking, fuse, words, type Embedder, type Reranker } from "./adapters.ts";
import { intact, subjectOf, type Chunk, type Locator } from "./corpus.ts";

/** `code` ranks declarations and sections in place of `lexical`, which then only sees the claims. */
export type Arm = "exact" | "lexical" | "code" | "vector";
export interface Query {
  principal: string;
  project: string;
  purpose: Purpose;
  text: string;
  /** Code is answered for this exact commit only. */
  commit: string;
  limit?: number;
  /** Only these. Everything else is left out before ranking, so it moves no score. Sections of documents are left out unless `kind` asks for them. */
  filter?: { readonly kind?: Chunk["kind"]; /** Starts of paths, such as `worker/`. */ readonly paths?: readonly string[]; readonly domains?: readonly string[] };
}
export interface Hit {
  rank: number;
  kind: Chunk["kind"];
  text: string;
  locator: Locator;
  version: string;
  textDigest: string;
  license: string | null;
  epoch: number;
  /** Other places that hold the same text. */
  alsoAt: readonly Locator[];
  /** True when another returned hit states the opposite. */
  disputed: boolean;
}
/**
 * `support` says whether the hits hold enough of the question to answer from.
 * "weak" hits are places to read and nothing to answer with. It is judged from
 * chunks this caller may read, so it tells nothing about others.
 */
export type Answer = { status: "found"; support: "sufficient" | "weak"; hits: readonly Hit[] } | { status: "insufficient-evidence"; hits: readonly [] };
const NOTHING: Answer = Object.freeze({ status: "insufficient-evidence", hits: Object.freeze([]) as readonly [] });

export interface EngineOptions {
  chunks: readonly Chunk[];
  policy: PolicyPort;
  admission: AdmissionPort;
  now: () => number;
  arms?: readonly Arm[];
  embedder?: Embedder;
  /** Off unless a measured comparison supports it. */
  reranker?: Reranker;
  /** Least share of the query's content words the best hit must hold, without an exact key. */
  minimumCoverage?: number;
  /** Least share of what the question's words could score that the best declaration must reach. It stops only the plainest misses. */
  minimumSupport?: number;
  /** Least cosine similarity for a vector hit. Such a hit may use other words than the query. */
  minimumSimilarity?: number;
  cacheSize?: number;
}
interface Ranked { readonly ids: readonly string[]; readonly support: "sufficient" | "weak" }
interface Scope { chunks: readonly Chunk[]; lexical: LexicalIndex | null; code: CodeIndex | null; vector: VectorIndex | null }

const stem = (word: string): string => (word.length > 4 ? word.replace(/(ings?|ed|es|s)$/, "") : word);
/** Text that names one thing: a catalogue ID, a path, or a camelCase or snake_case symbol. */
const NAMES_ONE_THING = /^(?=.*[\p{L}])(?:.*\p{L}-?\d.*|.*[/#_].*|.*\p{Ll}\p{Lu}.*)$/u;
/**
 * Share of the query's content words that a chunk holds. A name counts as one word that is
 * held whole or not at all: "SYN-999" must not be half found in every other "SYN-" entry.
 */
export function coverage(query: string, chunk: Chunk): number {
  const tokens = query.split(/[\s,;:()"'`<>[\]{}?!]+/).map((t) => t.replace(/\.+$/, "")).filter((t) => t !== "");
  const names = [...new Set(tokens.filter((t) => NAMES_ONE_THING.test(t)))];
  const wanted = [...new Set(contentWords(tokens.filter((t) => !NAMES_ONE_THING.test(t)).join(" ")).map(stem))];
  if (!names.length && !wanted.length) return 0;
  const whole = `${chunk.keys.join("\n")}\n${chunk.text}`, held = new Set(words(whole).map(stem));
  const found = names.filter((name) => whole.includes(name)).length + wanted.filter((word) => held.has(word)).length;
  return found / (names.length + wanted.length);
}

const wanted = (c: Chunk, f: Query["filter"]): boolean =>
  (f?.kind ? c.kind === f.kind : c.kind !== "section") && (!f || ((!f.paths || f.paths.some((p) => c.locator.source.startsWith(p))) && (!f.domains || f.domains.includes(c.domain))));

export class RetrievalEngine {
  #o: Required<Omit<EngineOptions, "embedder" | "reranker">> & Pick<EngineOptions, "embedder" | "reranker">;
  #corpus: string;
  #epoch = -1;
  #scopes = new Map<string, Scope>();
  #answers = new Map<string, Ranked>();
  /** Copies that nobody can change, so a digest taken once stays true. */
  #chunks: readonly Chunk[];
  #byId: Map<string, Chunk>;
  #subjects: ReadonlyMap<string, string>;

  constructor(options: EngineOptions) {
    this.#o = { arms: ["exact", "lexical"], minimumCoverage: 0.5, minimumSupport: 0.13, minimumSimilarity: 0.5, cacheSize: 256, ...options };
    // An unadmitted model may not even be started; the built-in fakes have no artifact.
    requireThat(!this.#o.arms.includes("vector") || this.#o.embedder, "no-embedder");
    this.#chunks = options.chunks.map((c) => deepFreeze(structuredClone(c)));
    this.#byId = new Map(this.#chunks.map((c) => [c.id, c]));
    requireThat(this.#byId.size === this.#chunks.length && this.#chunks.every(intact), "corpus-altered");
    this.#subjects = new Map(this.#chunks.map((c) => [c.id, subjectOf(c)]));
    this.#corpus = digestOf([...this.#byId.keys()].sort(byText));
  }

  #artifactAllowed(digest: string | null, query: Query, epoch: number): boolean {
    return digest === null || admitted(this.#o.admission, { subjectDigest: digest, project: query.project, purpose: query.purpose, now: this.#o.now() }, epoch);
  }
  #mayUse(chunk: Chunk, query: Query, epoch: number): boolean {
    const now = this.#o.now(), subject = this.#subjects.get(chunk.id) as string;
    return chunk.project === query.project && (chunk.commit === null || chunk.commit === query.commit) &&
      allowed(this.#o.policy, { principal: query.principal, project: query.project, classification: chunk.classification, purpose: query.purpose, operation: "retrieve", origin: chunk.kind, subject, now }) &&
      admitted(this.#o.admission, { subjectDigest: subject, project: query.project, purpose: query.purpose, now }, epoch);
  }

  /** Everything a cached value depends on. The principal and the set of allowed chunks are part of it. */
  cacheKey(query: Omit<Query, "text">, epoch: number, allowedIds: readonly string[]): string {
    const { embedder, reranker, arms } = this.#o;
    return digestOf({ corpus: this.#corpus, project: query.project, principal: query.principal, commit: query.commit, purpose: query.purpose, epoch, allowed: digestOf([...allowedIds].sort(byText)),
      embedding: arms.includes("vector") ? embedder?.version ?? null : null, reranker: reranker?.version ?? null, arms: [...arms] });
  }

  #epochNow(): number | null {
    let epoch: number;
    try { epoch = this.#o.admission.epoch(); } catch { return null; }
    // An epoch that goes back means restored or forged admission state.
    if (!Number.isSafeInteger(epoch) || epoch < this.#epoch) return null;
    if (epoch > this.#epoch) { this.purge(); this.#epoch = epoch; }
    return epoch;
  }
  purge(): void {
    for (const scope of this.#scopes.values()) scope.lexical?.close();
    this.#scopes.clear();
    this.#answers.clear();
  }
  get cached(): number { return this.#answers.size; }

  #scope(key: string, chunks: readonly Chunk[]): Scope {
    const held = this.#scopes.get(key);
    if (held) return held;
    const { arms, embedder } = this.#o;
    const code = arms.includes("code");
    const scope = { chunks, lexical: arms.includes("lexical") ? new LexicalIndex(code ? chunks.filter((c) => c.kind === "claim") : chunks) : null, code: code ? new CodeIndex(chunks.filter((c) => c.kind !== "claim")) : null, vector: arms.includes("vector") ? new VectorIndex(chunks, embedder as Embedder) : null };
    // One goes, not all: a caller who keeps changing the filter may not empty everybody's cache.
    if (this.#scopes.size >= 16) { const [oldest, old] = this.#scopes.entries().next().value as [string, Scope]; old.lexical?.close(); this.#scopes.delete(oldest); }
    this.#scopes.set(key, scope);
    return scope;
  }

  #rank(scope: Scope, query: Query, epoch: number): Ranked | null {
    const { arms, reranker, minimumCoverage, minimumSupport, minimumSimilarity } = this.#o, depth = 50;
    const exact = arms.includes("exact") ? exactRanking(scope.chunks, query.text) : [];
    const near = scope.vector?.search(query.text, depth, minimumSimilarity) ?? [];
    const code = scope.code?.search(query.text, depth, minimumSupport) ?? [];
    const others = [scope.lexical?.search(query.text, depth) ?? [], code, near];
    // An identifier the caller spelled out is what they asked for: it leads, and fusion orders the rest.
    const fused = fuse([...(exact.length ? [exact] : []), ...others]);
    let rest = fused.filter((id) => !exact.includes(id));
    if (reranker) {
      const pool = rest.slice(0, 20), rows = pool.map((id) => this.#byId.get(id) as Chunk);
      if (this.#epochNow() !== epoch || !this.#artifactAllowed(reranker.artifactDigest, query, epoch) || !rows.every((c) => this.#mayUse(c, query, epoch))) return null;
      const order = reranker.order(query.text, rows);
      requireThat(order.length === pool.length && new Set(order).size === pool.length && order.every((id) => pool.includes(id)), "reranker-changed-the-set");
      rest = [...order, ...rest.slice(20)];
    }
    // Weak overlap is not evidence. Chunks below the bar are dropped one by one, not only when all of them are weak.
    const ids = [...exact, ...rest.filter((id) => near.includes(id) || code.includes(id) || coverage(query.text, this.#byId.get(id) as Chunk) >= minimumCoverage)];
    // The other arms have a bar of their own. The code arm returns its best whatever it is worth, so it is asked again,
    // and a claim or a near vector that passed its bar stands without it.
    const alone = scope.code !== null && ids.every((id) => (this.#byId.get(id) as Chunk).kind !== "claim" && !near.includes(id));
    return { ids, support: !alone || (scope.code as CodeIndex).sufficient(query.text, ids.slice(0, 5)) ? "sufficient" : "weak" };
  }

  query(query: Query): Answer {
    const limit = query.limit ?? 5;
    requireThat(Number.isSafeInteger(limit) && limit >= 1 && limit <= 50 && query.text.length <= 4_000 && Object.values(query.filter ?? {}).every((v) => v === undefined || typeof v === "string" || v.length <= 200) && /^[0-9a-f]{40}$/.test(query.commit), "invalid-query");
    const epoch = this.#epochNow();
    if (epoch === null || query.purpose === "training") return NOTHING;
    const { embedder, reranker, arms } = this.#o;
    const artifactsLive = (): boolean => (!arms.includes("vector") || this.#artifactAllowed((embedder as Embedder).artifactDigest, query, epoch)) &&
      (!reranker || this.#artifactAllowed(reranker.artifactDigest, query, epoch));
    if (!artifactsLive()) return NOTHING;
    const usable = this.#chunks.filter((c) => wanted(c, query.filter) && this.#mayUse(c, query, epoch));
    if (!usable.length) return NOTHING;
    // A filter narrows the search. It never hides that somebody disagrees with a result.
    const versions = this.#chunks.filter((c) => c.conflictGroup !== null && this.#mayUse(c, query, epoch));
    const scopeKey = this.cacheKey(query, epoch, usable.map((c) => c.id)), key = digestOf([scopeKey, query.text, versions.map((c) => c.id).sort(byText)]);
    const cached = this.#answers.get(key), calculated = cached ?? this.#rank(this.#scope(scopeKey, usable), query, epoch);
    if (!calculated) return NOTHING;
    const ranked = cached ?? { ids: this.#withDisputes(calculated.ids, versions), support: calculated.support };
    // Even a record that was never returned can affect corpus statistics and the order.
    if (this.#epochNow() !== epoch || !artifactsLive() || ![...new Set([...usable, ...versions])].every((c) => this.#mayUse(c, query, epoch))) return NOTHING;
    const hits = this.#present(ranked.ids, limit, epoch);
    if (this.#epochNow() !== epoch) return NOTHING;
    if (!cached) {
      if (this.#answers.size >= this.#o.cacheSize) this.#answers.delete(this.#answers.keys().next().value as string);
      this.#answers.set(key, ranked);
    }
    return hits.length ? { status: "found", support: ranked.support, hits } : NOTHING;
  }

  /** A disputed claim brings every version the caller may see, directly behind the first one that ranked. */
  #withDisputes(ids: readonly string[], versions: readonly Chunk[]): string[] {
    const out = new Set<string>();
    for (const id of ids) {
      out.add(id);
      const group = (this.#byId.get(id) as Chunk).conflictGroup;
      if (group !== null) for (const c of versions) if (c.conflictGroup === group) out.add(c.id);
    }
    return [...out];
  }

  #present(ids: readonly string[], limit: number, epoch: number): Hit[] {
    const chunks = ids.map((id) => this.#byId.get(id) as Chunk);
    // The same text once, with every place it was found. Different texts are never merged.
    const unique = new Map<string, Chunk[]>();
    for (const c of chunks) { const same = unique.get(c.textDigest); if (same) same.push(c); else unique.set(c.textDigest, [c]); }
    const groupsOf = (list: readonly Chunk[]) => list.map((c) => c.conflictGroup).filter((g) => g !== null);
    const texts = new Map<string, number>();
    for (const list of unique.values()) for (const g of new Set(groupsOf(list))) texts.set(g, (texts.get(g) ?? 0) + 1);
    const hits: Hit[] = [], shown = new Set<string>();
    for (const same of unique.values()) {
      const c = same[0] as Chunk, disputes = groupsOf(same).filter((g) => (texts.get(g) as number) > 1);
      // The limit never cuts a dispute in half.
      if (hits.length >= limit && !disputes.some((g) => shown.has(g))) continue;
      disputes.forEach((g) => shown.add(g));
      // "Disputed" speaks only of versions this caller can see: more would reveal a denied one.
      hits.push({ rank: hits.length + 1, kind: c.kind, text: c.text, locator: c.locator, version: c.version, textDigest: c.textDigest, license: c.license, epoch,
        alsoAt: same.slice(1).map((o) => o.locator), disputed: disputes.length > 0 });
    }
    return hits;
  }
}
