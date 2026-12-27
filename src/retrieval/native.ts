// The control side of the native search (`native/crates/sceno-retrieval`, #240). Off by default.
//
//   authorise -> send -> search -> authorise again -> return
//
// The process gets the declarations that policy and admission allow this principal
// and nothing else, so what is denied can move no score, count or time of its own.
// It returns IDs and numbers. Text and place always come from our own chunk.
import { NativeIndexProcess } from "../index/native.ts";
import { deepFreeze } from "../policy/digest.ts";
import { admitted, allowed, requireThat, type AdmissionPort, type PolicyPort } from "../research/ports.ts";
import { intact, subjectOf, type Chunk, type Locator } from "./corpus.ts";
import { EVERYDAY_WORDS, IDEAS } from "./glossary.ts";

export const RETRIEVAL_CONTRACT = "scenographist-model.native-retrieval/v1";
export const startRetrieval = (binary: string, options: { sha256?: string; timeoutMs?: number } = {}): Promise<NativeIndexProcess> => NativeIndexProcess.start(binary, { ...options, contract: RETRIEVAL_CONTRACT });

/** What the first hits hold of a question. Shares are by weight: a rare word weighs more. */
export interface Evidence {
  readonly asked: number; readonly unknown: number; readonly held: number; readonly about: number;
  readonly literal: number; readonly together: number; readonly gap: number; readonly support: number;
}
export interface Vectors { /** Digest of the encoder's identity (#229). */ readonly encoder: string; readonly dimension: number; readonly of: ReadonlyMap<string, Float32Array> }
export interface NativeHit { readonly rank: number; readonly id: string; readonly text: string; readonly locator: Locator; readonly version: string; readonly named: boolean; readonly lexical: number | null; readonly cosine: number | null }
export interface NativeAnswer { readonly support: "sufficient" | "weak"; readonly hits: readonly NativeHit[]; readonly evidence: Evidence; readonly named: number; readonly unknownNames: number }
export interface Rights { readonly principal: string; readonly project: string; readonly commit: string; readonly policy: PolicyPort; readonly admission: AdmissionPort; readonly now: () => number }

/** Hits that the verdict is about. */
export const JUDGED = 5;
let scopes = 0;
const bytesOf = (rows: readonly Float32Array[], dimension: number): Uint8Array => {
  requireThat(rows.every((r) => r.length === dimension), "vector-shape");
  const out = new DataView(new ArrayBuffer(rows.length * dimension * 4));
  rows.forEach((r, i) => r.forEach((x, j) => out.setFloat32((i * dimension + j) * 4, x, true)));
  return new Uint8Array(out.buffer);
};

export class NativeRetrieval {
  readonly documents: number;
  readonly #process: NativeIndexProcess; readonly #rights: Rights; readonly #claim: Readonly<Record<string, unknown>>; readonly #epoch: number;
  readonly #chunks: ReadonlyMap<string, Chunk>; readonly #vectors: Pick<Vectors, "encoder" | "dimension"> | null;
  private constructor(process: NativeIndexProcess, rights: Rights, claim: Readonly<Record<string, unknown>>, epoch: number, chunks: ReadonlyMap<string, Chunk>, vectors: Vectors | null) {
    this.#process = process; this.#rights = rights; this.#claim = claim; this.#epoch = epoch; this.#chunks = chunks; this.#vectors = vectors; this.documents = chunks.size;
  }

  static async open(process: NativeIndexProcess, chunks: readonly Chunk[], rights: Rights, vectors: Vectors | null = null): Promise<NativeRetrieval> {
    const epoch = rights.admission.epoch(), { project, principal, commit } = rights;
    requireThat(Number.isSafeInteger(epoch) && epoch >= 0 && /^[0-9a-f]{40}$/.test(commit), "rights-unknown");
    requireThat(chunks.every((c) => c.kind === "symbol" && intact(c)), "corpus-altered");
    const mine = new Map(chunks.filter((c) => mayUse(c, rights, epoch)).map((c) => [c.id, deepFreeze(structuredClone(c))]));
    const documents = [...mine.values()].map((c) => ({ id: c.id, path: c.locator.source, name: c.keys[0], kind: c.context?.kind ?? "", note: c.context?.note ?? "", header: c.context?.header ?? "", text: c.text }));
    // A vector is derived from its text, so it needs the same right.
    const own = vectors ? [...vectors.of].filter(([id]) => mine.has(id)) : [];
    const claim = { scope: `r${++scopes}`, project, principal, commit, epoch };
    const announced = vectors && { encoder: vectors.encoder, dimension: vectors.dimension, documents: own.map(([id]) => id) };
    await process.ask({ op: "open", claim, glossary: { ideas: IDEAS, everyday: EVERYDAY_WORDS }, documents, vectors: announced }, vectors ? bytesOf(own.map(([, v]) => v), vectors.dimension) : undefined);
    const made = new NativeRetrieval(process, rights, claim, epoch, mine, vectors);
    await made.#still();
    return made;
  }

  /** Whose rights and whose texts these are. */
  get of(): { readonly project: string; readonly principal: string; readonly commit: string } { const { project, principal, commit } = this.#rights; return { project, principal, commit }; }

  /** What was found under rights that no longer hold is thrown away, and so is the scope. */
  async #still(): Promise<void> {
    if (this.#rights.admission.epoch() === this.#epoch) return;
    await this.close();
    requireThat(false, "access-withdrawn");
  }

  /** `vector` is the question under the same encoder. Without it only words and names count. */
  async search(text: string, { limit = JUDGED, vector, least }: { limit?: number; vector?: { encoder: string; values: Float32Array }; least?: number } = {}): Promise<NativeAnswer> {
    await this.#still();
    requireThat(least === undefined || (Number.isFinite(least) && Math.abs(least) <= 1), "invalid-limit");
    requireThat(Number.isSafeInteger(limit) && limit >= 1 && limit <= 200, "invalid-limit");
    requireThat(!vector || (this.#vectors !== null && vector.encoder === this.#vectors.encoder), "vector-of-another-encoder");
    const reply = await this.#process.ask(
      { op: "search", claim: this.#claim, text, limit, judged: Math.min(JUDGED, limit), vector: vector ? { encoder: vector.encoder, dimension: vector.values.length } : null, least: least ?? null },
      vector && bytesOf([vector.values], vector.values.length)) as { hits: { id: string; named: boolean; lexical: number | null; cosine: number | null }[]; named: number; unknownNames: number; evidence: Evidence };
    await this.#still();
    const { evidence, named, unknownNames } = reply;
    const hits = reply.hits.map((h, i): NativeHit => {
      const c = this.#chunks.get(h.id);
      // The process may only name what it was given, and the right is asked for again.
      if (!c || !mayUse(c, this.#rights, this.#epoch)) return requireThat(false, "access-withdrawn") as never;
      return { rank: i + 1, id: c.id, text: c.text, locator: c.locator, version: c.version, named: h.named, lexical: h.lexical, cosine: h.cosine };
    });
    return { support: enough({ evidence, named, unknownNames }) && hits.length ? "sufficient" : "weak", hits, evidence, named, unknownNames };
  }
  async close(): Promise<void> { await this.#process.ask({ op: "close", scope: this.#claim["scope"] }).catch(() => {}); }
}

function mayUse(c: Chunk, { principal, project, commit, policy, admission, now }: Rights, epoch: number): boolean {
  const subject = subjectOf(c), at = now(), purpose = "retrieval" as const;
  return c.project === project && c.commit === commit &&
    allowed(policy, { principal, project, classification: c.classification, purpose, operation: "retrieve", origin: c.kind, subject, now: at }) &&
    admitted(admission, { subjectDigest: subject, project, purpose, now: at }, epoch);
}

/**
 * Whether the first hits are enough to answer from. They have to be about the
 * question and not only mention its words, and nothing important may be missing
 * from all of them. A cosine plays no part: near is not the same as answered.
 *
 * Set on the 220 older questions so that 95% of those without an answer are
 * declined. It then also declines many that have one (docs/native/retrieval.md).
 */
const ABOUT = 0.3, GAP = 0.2, GAP_WHEN_NAMED = 0.35, UNKNOWN = 1, ASKED = 64;
export function enough({ evidence: e, named, unknownNames }: Pick<NativeAnswer, "evidence" | "named" | "unknownNames">): boolean {
  // In a very long question no single word weighs enough to be missed, and the ranking didn't use all of it.
  if (!(e.unknown <= UNKNOWN) || !(e.asked <= ASKED)) return false;
  return (named > 0 && unknownNames === 0 && e.gap <= GAP_WHEN_NAMED) || (e.asked > 0 && e.about >= ABOUT && e.gap <= GAP);
}
