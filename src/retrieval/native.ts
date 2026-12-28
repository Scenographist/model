// The control side of the native search (`native/crates/sceno-retrieval`, #240). Off by default.
//
//   authorise -> send -> search -> authorise again -> return
//
// The process gets the declarations that policy and admission allow this principal
// and nothing else, so what is denied can move no score, count or time of its own.
// It returns IDs and numbers. Text and place always come from our own chunk.
import type { Invalidation } from "../policy/engine.ts";
import { createHash } from "node:crypto";
import { NativeIndexProcess } from "../index/native.ts";
import { deepFreeze } from "../policy/digest.ts";
import { admitted, allowed, requireThat, type AdmissionPort, type PolicyPort } from "../research/ports.ts";
import { intact, subjectOf, type Chunk, type Locator } from "./corpus.ts";
import { EVERYDAY_WORDS, IDEAS } from "./glossary.ts";
import { unanswerable, type Unanswerable } from "../assistant/question.ts";

export const RETRIEVAL_CONTRACT = "scenographist-model.native-retrieval/v1";
export const startRetrieval = (binary: string, options: { sha256?: string; timeoutMs?: number } = {}): Promise<NativeIndexProcess> => NativeIndexProcess.start(binary, { ...options, contract: RETRIEVAL_CONTRACT });

/** What the first hits hold of a question. Shares are by weight: a rare word weighs more. */
export interface Evidence {
  readonly asked: number; readonly unknown: number; readonly held: number; readonly about: number;
  readonly literal: number; readonly together: number; readonly gap: number; readonly support: number;
  readonly mean: number; readonly silent: number; readonly lead: number;
}
export interface Vectors { /** Digest of the encoder's identity (#229). */ readonly encoder: string; readonly dimension: number; readonly of: ReadonlyMap<string, Float32Array> }
export interface Reading { readonly id: string; readonly text: string; readonly locator: Locator; readonly version: string }
export interface NativeHit extends Reading { readonly rank: number; readonly named: boolean; /** Declarations of the same constant with another value. */ readonly differs: readonly string[]; readonly lexical: number | null; readonly cosine: number | null }
export interface NativeAnswer { readonly support: "sufficient" | "weak"; /** Why no search can answer it, whatever was found. */ readonly barred: Unanswerable | null; readonly hits: readonly NativeHit[]; readonly evidence: Evidence; readonly named: number; readonly unknownNames: number }
export interface Rights { readonly principal: string; readonly project: string; readonly commit: string; readonly policy: PolicyPort; readonly admission: AdmissionPort; readonly now: () => number; /** The commit that is current now. Without it nobody checks whether this one is old. */ readonly head?: () => string }

/** Hits that the verdict is about. */
export const JUDGED = 5;
let scopes = 0;
const digest = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const bytesOf = (rows: readonly Float32Array[], dimension: number): Uint8Array => {
  requireThat(rows.every((r) => r.length === dimension), "vector-shape");
  const out = new DataView(new ArrayBuffer(rows.length * dimension * 4));
  rows.forEach((r, i) => r.forEach((x, j) => out.setFloat32((i * dimension + j) * 4, x, true)));
  return new Uint8Array(out.buffer);
};

export class NativeRetrieval {
  readonly documents: number;
  readonly #process: NativeIndexProcess; readonly #rights: Rights; readonly #claim: Readonly<Record<string, unknown>>; readonly #epoch: number;
  readonly #chunks: ReadonlyMap<string, Held>; readonly #differing: ReadonlyMap<string, readonly string[]>; readonly #vectors: Pick<Vectors, "encoder" | "dimension"> | null;
  #withdrawn = false;
  private constructor(process: NativeIndexProcess, rights: Rights, claim: Readonly<Record<string, unknown>>, epoch: number, chunks: ReadonlyMap<string, Held>, vectors: Vectors | null) {
    this.#process = process; this.#rights = rights; this.#claim = claim; this.#epoch = epoch; this.#chunks = chunks; this.#differing = differing([...chunks.values()].map((h) => h.chunk)); this.#vectors = vectors; this.documents = chunks.size;
  }

  static async open(process: NativeIndexProcess, chunks: readonly Chunk[], rights: Rights, vectors: Vectors | null = null): Promise<NativeRetrieval> {
    const epoch = rights.admission.epoch(), { project, principal, commit } = rights;
    requireThat(Number.isSafeInteger(epoch) && epoch >= 0 && /^[0-9a-f]{40}$/.test(commit), "rights-unknown");
    requireThat(chunks.every((c) => c.kind === "symbol" && intact(c)), "corpus-altered");
    const held = chunks.map((c): Held => { const chunk = deepFreeze(structuredClone(c)); return { chunk, subject: subjectOf(chunk) }; });
    const mine = new Map(held.filter((h) => mayUse(h, rights, epoch)).map((h) => [h.chunk.id, h]));
    const documents = [...mine.values()].map(({ chunk: c }) => ({ id: c.id, path: c.locator.source, name: c.keys[0], kind: c.context?.kind ?? "", note: c.context?.note ?? "", header: c.context?.header ?? "", text: c.text }));
    // A vector is derived from its text, so it needs the same right.
    const own = vectors ? [...vectors.of].filter(([id]) => mine.has(id)) : [];
    const claim = { scope: `r${++scopes}`, project, principal, commit, epoch };
    const raw = vectors ? bytesOf(own.map(([, v]) => v), vectors.dimension) : undefined;
    const announced = vectors && { encoder: vectors.encoder, dimension: vectors.dimension, documents: own.map(([id]) => id), sha256: digest(raw!) };
    await process.ask({ op: "open", claim, glossary: { ideas: IDEAS, everyday: EVERYDAY_WORDS }, documents, vectors: announced }, raw);
    const made = new NativeRetrieval(process, rights, claim, epoch, mine, vectors);
    await made.#still();
    return made;
  }

  /** Whose rights and whose texts these are. */
  get of(): { readonly project: string; readonly principal: string; readonly commit: string } { const { project, principal, commit } = this.#rights; return { project, principal, commit }; }

  /** One text by its ID, or null. A text that this caller may not read and one that doesn't exist look the same. */
  read(id: string): Reading | null {
    const own = this.#withdrawn ? undefined : this.#chunks.get(id);
    return own && mayUse(own, this.#rights, this.#epoch) ? { id, text: own.chunk.text, locator: own.chunk.locator, version: own.chunk.version } : null;
  }
  /** Refuses if anything that was found so far may no longer leave. */
  still(): Promise<void> { return this.#still(); }

  /** What was found under rights that no longer hold is thrown away, and so is the scope. */
  async #still(): Promise<void> {
    requireThat(!this.#withdrawn, "access-withdrawn");
    requireThat(!this.#rights.head || this.#rights.head() === this.#rights.commit, "stale-commit");
    if (this.#rights.admission.epoch() === this.#epoch) return;
    await this.close();
    requireThat(false, "access-withdrawn");
  }

  /**
   * Give this to `PolicyEngine.onInvalidate`, for a withdrawal that raises no epoch. A withdrawn text would still
   * weigh in the rank and the numbers of every other question, so the whole scope ends. Open it again without the text.
   */
  invalidate(event: Invalidation): boolean {
    const { project } = this.#rights;
    if (event.kind !== "all" && (event.project !== project || (event.kind === "asset" && ![...this.#chunks.values()].some((c) => c.subject === event.digest)))) return false;
    this.#withdrawn = true;
    void this.close();
    return true;
  }

  /** `vector` is the question under the same encoder. Without it only words and names count. */
  async search(text: string, { limit = JUDGED, vector, least, plain = false }: { limit?: number; vector?: { encoder: string; values: Float32Array }; least?: number; /** Rank as `code-index.ts` does, to compare both. */ plain?: boolean } = {}): Promise<NativeAnswer> {
    await this.#still();
    requireThat(least === undefined || (Number.isFinite(least) && Math.abs(least) <= 1), "invalid-limit");
    requireThat(Number.isSafeInteger(limit) && limit >= 1 && limit <= 200, "invalid-limit");
    requireThat(!vector || (this.#vectors !== null && vector.encoder === this.#vectors.encoder), "vector-of-another-encoder");
    const raw = vector && bytesOf([vector.values], vector.values.length);
    const reply = await this.#process.ask(
      { op: "search", claim: this.#claim, text, limit, judged: Math.min(JUDGED, limit), vector: vector ? { encoder: vector.encoder, dimension: vector.values.length, sha256: digest(raw!) } : null, least: least ?? null, plain },
      raw).catch((error: unknown) => { requireThat(!this.#withdrawn, "access-withdrawn"); throw error; }) as { hits: { id: string; named: boolean; lexical: number | null; cosine: number | null }[]; named: number; unknownNames: number; evidence: Evidence };
    await this.#still();
    const { evidence, named, unknownNames } = reply;
    const hits = reply.hits.map((h, i): NativeHit => {
      const own = this.#chunks.get(h.id);
      // The process may only name what it was given, and the right is asked for again.
      if (!own || !mayUse(own, this.#rights, this.#epoch)) return requireThat(false, "access-withdrawn") as never;
      const c = own.chunk;
      return { rank: i + 1, id: c.id, text: c.text, locator: c.locator, version: c.version, named: h.named, differs: (this.#differing.get(c.id) ?? []).filter((id) => mayUse(this.#chunks.get(id) as Held, this.#rights, this.#epoch)), lexical: h.lexical, cosine: h.cosine };
    });
    const barred = unanswerable(text);
    return { support: barred === null && hits.length && enough({ evidence, named, unknownNames }) ? "sufficient" : "weak", barred, hits, evidence, named, unknownNames };
  }
  async close(): Promise<void> { await this.#process.ask({ op: "close", scope: this.#claim["scope"] }).catch(() => {}); }
}

/** A frozen copy with the digest that its rights are about. Nothing can change it, so one digest is enough. */
interface Held { readonly chunk: Chunk; readonly subject: string }
function mayUse({ chunk: c, subject }: Held, { principal, project, commit, policy, admission, now }: Rights, epoch: number): boolean {
  const at = now(), purpose = "retrieval" as const;
  return c.project === project && c.commit === commit &&
    allowed(policy, { principal, project, classification: c.classification, purpose, operation: "retrieve", origin: c.kind, subject, now: at }) &&
    admitted(admission, { subjectDigest: subject, project, purpose, now: at }, epoch);
}

/**
 * Constants that are written down more than once with different values, by the ID
 * of each. A limit in TypeScript and its copy in Python must agree, and an answer
 * from one of them has to say that the other exists. Which one is right is not
 * decided here. Only plain numbers and strings are compared.
 */
function differing(chunks: Iterable<Chunk>): ReadonlyMap<string, readonly string[]> {
  const by = new Map<string, { id: string; value: string }[]>();
  for (const c of chunks) {
    const name = c.keys[0] as string;
    // One word such as `limit` is a different thing in every file.
    if (!/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(name)) continue;
    const value = /^(?:export )?(?:(?:const|static|pub const) )?[A-Z0-9_]+(?:: ?[\w.[\]]+)? ?= ?(-?\d[\d_]*(?:\.\d+)?|"[^"\\]*"|'[^'\\]*')(?: as const)?;?\s*(?:(?:\/\/|#).*)?$/.exec(c.text.trim())?.[1];
    if (value === undefined) continue;
    const plain = /^["']/.test(value) ? JSON.stringify(value.slice(1, -1)) : String(Number(value.replaceAll("_", "")));
    by.set(name, [...(by.get(name) ?? []), { id: c.id, value: plain }]);
  }
  return new Map([...by.values()].filter((l) => new Set(l.map((x) => x.value)).size > 1).flatMap((l) => l.map((x) => [x.id, l.filter((o) => o.value !== x.value).map((o) => o.id)] as const)));
}

/**
 * Whether the first hits are enough to answer from: a sum of four things, each of
 * which can only speak for the question or only against it.
 *
 *   mean    the hits hold much of it together. One hit alone can be chance.
 *   silent  a heavy word is in no name, path or comment, so nothing is about it.
 *   lead    the first hit stands out from the tenth.
 *   named   it spells out a declaration that exists, and none that doesn't.
 *
 * A cosine plays no part: near is not the same as answered. Set on the 340 older
 * questions (docs/native/retrieval.md). How well the first score did (`support`)
 * and how long a question is would fit those better, but only because the authors
 * wrote longer questions when there was an answer.
 */
const WORTH = { mean: 2, silent: -3, lead: 1.2, named: 1 }, ENOUGH = 0.45, TOGETHER = 0.5, ASKED = 64;
export function enough({ evidence: e, named, unknownNames }: Pick<NativeAnswer, "evidence" | "named" | "unknownNames">): boolean {
  // In a very long question no single word weighs enough to be missed, and the ranking didn't use all of it.
  if (!(e.asked <= ASKED) || !(e.mean > 0)) return false;
  // Several missing words are each too light for `silent`. Half of the question has to be there at all.
  if (!(e.together >= TOGETHER)) return false;
  return worth({ evidence: e, named, unknownNames }) >= ENOUGH;
}
/** The sum that is compared with 0.45. Never shown to a user: it is no probability. */
export const worth = ({ evidence: e, named, unknownNames }: Pick<NativeAnswer, "evidence" | "named" | "unknownNames">): number =>
  WORTH.mean * e.mean + WORTH.silent * e.silent + WORTH.lead * e.lead + (named > 0 && unknownNames === 0 ? WORTH.named : 0);
