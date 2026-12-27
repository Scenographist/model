// What may leave the control plane for a Python or Rust worker (#218): the text of
// records that hold a right for one exact use, now, in one project. A worker never
// gets a file, an archive, a report, a path to open or a token. This is no second
// register: every item points at a row or declaration that `reconcile` or the
// symbol index already has.
import { claimChunks, intact, subjectOf, type Chunk } from "../retrieval/corpus.ts";
import { byText, canonicalJson, digestOf } from "./canonical.ts";
import { admitted, allowed, requireThat, type AdmissionPort, type Classification, type PolicyPort, type Purpose } from "./ports.ts";
import type { Report } from "./reconcile.ts";
import type { Invalidation } from "../policy/engine.ts";

export const PROJECTION_SCHEMA = "sceno.model.research-projection/v1";
export const USES = ["cite", "index", "embed", "evaluate", "train", "export"] as const;
export type Use = (typeof USES)[number];
/** Training and export have no way out from here, whatever anybody recorded. */
const PURPOSE: Readonly<Record<Use, Purpose | null>> = Object.freeze({ cite: "retrieval", index: "retrieval", embed: "retrieval", evaluate: "evaluation", train: null, export: null });
export const PROJECTION_LIMITS = Object.freeze({ items: 5_000, bytes: 4 * 1024 ** 2 });

/** What an operator recorded about one subject. Nobody having recorded anything means no. */
export interface UseRecord { readonly uses: readonly Use[]; readonly expiresAt: number }
export type UseRecords = (project: string, subject: string) => UseRecord | null;

export const WITHHELD = ["altered", "other-project", "source-not-allowed", "not-admitted", "rights-unknown", "use-not-granted", "rights-expired", "license-unknown"] as const;
export type Withheld = (typeof WITHHELD)[number];

export interface Candidate {
  readonly chunk: Chunk;
  /** Where counts belong. Two populations are never added up. */
  readonly population: string;
  /** Digests of every file that had a part in it, corrections included. */
  readonly sources: readonly string[];
  readonly corrections: readonly string[];
}
export interface ProjectionItem {
  readonly id: string;
  /** What admission and use records are about. Any change of text, place, license or version gives another one. */
  readonly subject: string;
  readonly kind: Chunk["kind"];
  readonly canonicalId: string;
  readonly revision: string;
  readonly locator: Chunk["locator"];
  readonly text: string;
  readonly textSha256: string;
  readonly sources: readonly string[];
  readonly corrections: readonly string[];
  readonly license: string | null;
  readonly classification: readonly Classification[];
  readonly conflictGroup: string | null;
  /** Reading and admitting a claim proves nothing about it. A declaration is what the file says. */
  readonly verification: "unverified" | "source-text";
  readonly expiresAt: number;
}
export interface Projection {
  readonly schema: typeof PROJECTION_SCHEMA;
  /** True only when the input says that it is made up. */
  readonly fixture: boolean;
  readonly project: string;
  readonly use: Use;
  readonly epoch: number;
  readonly issuedAt: number;
  /** The first moment at which one of the items runs out. */
  readonly expiresAt: number;
  readonly items: readonly ProjectionItem[];
  readonly digest: string;
}
export interface Outcome { readonly id: string; readonly population: string; readonly canonicalId: string; readonly outcome: "projected" | Withheld }

/** The claims of a crosswalk, each with every file that any of its rows came from. */
export function claimCandidates(report: Report, scope: Parameters<typeof claimChunks>[1]): Candidate[] {
  const files = new Map(report.sources.map((s) => [s.id, s])), sources = new Map<string, Set<string>>(), corrections = new Map<string, string[]>();
  for (const row of report.rows) {
    const s = files.get(row.source);
    if (!s || row.resolvedId === null) continue;
    const key = `${s.role === "evidence" || s.role === "correction" || s.role === "alias" ? s.refersTo : s.population}:${row.resolvedId}`;
    sources.set(key, (sources.get(key) ?? new Set()).add(s.sha256));
    if (row.disposition === "correction-applied") corrections.set(key, [...(corrections.get(key) ?? []), row.locator]);
  }
  return claimChunks(report, scope).map((chunk) => {
    const key = chunk.locator.source;
    return { chunk, population: key.slice(0, key.indexOf(":")), sources: [...(sources.get(key) ?? [])].sort(byText), corrections: (corrections.get(key) ?? []).sort(byText) };
  });
}

export interface ProjectOptions {
  readonly project: string; readonly principal: string; readonly use: Use; readonly fixture: boolean;
  readonly policy: PolicyPort; readonly admission: AdmissionPort; readonly records: UseRecords;
  readonly clock: () => number;
}

/**
 * One use, one project, one epoch. Every candidate gets exactly one outcome.
 * The outcomes and the projection are private; `projectionSummary` holds counts alone.
 */
export function project(candidates: readonly Candidate[], o: ProjectOptions): { projection: Projection; outcomes: readonly Outcome[] } {
  const purpose = Object.hasOwn(PURPOSE, o.use) ? PURPOSE[o.use] : null;
  requireThat(purpose !== null, "use-not-served", o.use);
  requireThat(new Set(candidates.map((c) => c.chunk.id)).size === candidates.length, "candidate-twice");
  const epoch = o.admission.epoch(), now = o.clock(), files = new Map<string, boolean>();
  const readable = (subject: string, chunk: Chunk): boolean => {
    const known = files.get(subject);
    if (known !== undefined) return known;
    const ok = allowed(o.policy, { principal: o.principal, project: o.project, classification: chunk.classification, purpose, operation: "retrieve", origin: chunk.locator.source, subject, now });
    files.set(subject, ok);
    return ok;
  };
  const items: ProjectionItem[] = [];
  const outcomes = candidates.map(({ chunk, population, sources, corrections }): Outcome => {
    const subject = subjectOf(chunk), say = (outcome: Outcome["outcome"]): Outcome => ({ id: chunk.id, population, canonicalId: chunk.locator.source, outcome });
    if (!intact(chunk)) return say("altered");
    if (chunk.project !== o.project) return say("other-project");
    // A claim whose origin nobody can name could never be withdrawn.
    if (sources.length === 0 || !sources.every((s) => readable(s, chunk))) return say("source-not-allowed");
    if (!admitted(o.admission, { subjectDigest: subject, project: o.project, purpose, now }, epoch)) return say("not-admitted");
    const record = o.records(o.project, subject);
    if (!record) return say("rights-unknown");
    if (!record.uses.includes(o.use)) return say("use-not-granted");
    if (!Number.isSafeInteger(record.expiresAt) || record.expiresAt <= now) return say("rights-expired");
    if (chunk.license === null && o.use !== "cite") return say("license-unknown");
    items.push({
      id: chunk.id, subject, kind: chunk.kind, canonicalId: chunk.locator.source, revision: chunk.version, locator: chunk.locator, text: chunk.text, textSha256: chunk.textDigest,
      sources, corrections, license: chunk.license, classification: chunk.classification, conflictGroup: chunk.conflictGroup, verification: chunk.kind === "claim" ? "unverified" : "source-text", expiresAt: record.expiresAt,
    });
    return say("projected");
  });
  requireThat(items.length <= PROJECTION_LIMITS.items, "projection-too-large");
  const body = { schema: PROJECTION_SCHEMA, fixture: o.fixture, project: o.project, use: o.use, epoch, issuedAt: now, expiresAt: items.reduce((least, i) => Math.min(least, i.expiresAt), Number.MAX_SAFE_INTEGER), items: items.sort((a, b) => byText(a.id, b.id)) } as const;
  const projection: Projection = { ...body, digest: digestOf(body) };
  requireThat(encodeProjection(projection).length <= PROJECTION_LIMITS.bytes, "projection-too-large");
  // A withdrawal during the work makes all of it void, not only the item it was about.
  files.clear();
  requireThat(o.admission.epoch() === epoch && candidates.every((c, i) => outcomes[i]?.outcome !== "projected" || c.sources.every((s) => readable(s, c.chunk))), "access-withdrawn");
  return { projection, outcomes };
}
export const encodeProjection = (p: Projection): Buffer => Buffer.from(canonicalJson(p));

/** Counts for each population, without a name, an identifier or a sum over populations. */
export function projectionSummary(outcomes: readonly Outcome[]): readonly Readonly<Record<string, number>>[] {
  const by = new Map<string, Record<string, number>>();
  for (const { population, outcome } of outcomes) {
    const own = by.get(population) ?? {};
    own[outcome] = (own[outcome] ?? 0) + 1;
    by.set(population, own);
  }
  return [...by.entries()].sort(([a], [b]) => byText(a, b)).map(([, counts]) => counts);
}

/** Gives the bytes to a worker, and remembers what it has to drop later. */
export class ProjectionGate {
  readonly #admission: AdmissionPort;
  readonly #clock: () => number;
  readonly #live = new Map<string, Projection>();
  readonly #drop: (projection: Projection) => void;
  /** `drop` tells the worker to forget the projection and everything made from it. */
  constructor(o: { admission: AdmissionPort; clock: () => number; drop: (projection: Projection) => void }) { this.#admission = o.admission; this.#clock = o.clock; this.#drop = o.drop; }

  #forget(which: (p: Projection) => boolean): number {
    const gone = [...this.#live.values()].filter(which);
    for (const p of gone) this.#live.delete(p.digest);
    for (const p of gone) this.#drop(p);
    return gone.length;
  }
  /** Whether results made from this projection may still be used. Asking also drops what no longer may. */
  live(digest: string): boolean {
    const epoch = this.#admission.epoch(), now = this.#clock();
    this.#forget((p) => p.epoch !== epoch || p.expiresAt <= now);
    return this.#live.has(digest);
  }
  /** An empty projection is never sent: a worker that has nothing to do is not started. */
  send<T>(projection: Projection, worker: (bytes: Buffer) => T): T | null {
    const { digest, ...body } = projection;
    requireThat(digestOf(body) === digest, "projection-altered");
    if (projection.items.length === 0) return null;
    requireThat(projection.epoch === this.#admission.epoch() && projection.expiresAt > this.#clock(), "access-withdrawn");
    this.#live.set(digest, projection);
    return worker(encodeProjection(projection));
  }
  /** Give this to `PolicyEngine.onInvalidate`. Returns how many projections are gone. */
  invalidate(event: Invalidation): number {
    return this.#forget((p) => event.kind === "all" || (event.project === p.project && (event.kind === "project" || p.items.some((i) => i.sources.includes(event.digest)))));
  }
}
