// Reads verified engineering memory (#15). It holds evidence, never authority: on
// every query the current admissions, generation and epoch come from outside, and
// a record that is not covered by them right now does not exist for the caller.
//
// A result is a candidate explanation for a person to review. There is no way to
// apply one from here.
import { byText } from "../research/canonical.ts";
import { allowed, type PolicyPort, type Purpose, type Rights } from "../research/ports.ts";
import { evidenceProblems, recordId, type Kind, type MemoryRecord } from "./records.ts";

export interface AdmissionRecord {
  state: "pending-review" | "approved" | "rejected" | "revoked";
  /** The memory record ID this decision covers. */
  subject: string;
  project: string;
  testedSha: string;
  reviewer: string;
  rights: Rights;
  expiresAt: number;
}
/** One consistent reading of the product's admission authority and active generation. */
export interface AuthoritySnapshot {
  epoch: number;
  killSwitchEngaged: boolean;
  /** Principals whose reviewer key is active. A forged or withdrawn reviewer is not among them. */
  reviewers: readonly string[];
  admissions: Readonly<Record<string, AdmissionRecord>>;
  generation: { digest: string; epoch: number; expiresAt: number; admissions: readonly string[] } | null;
}
export interface AuthorityPort { snapshot(): AuthoritySnapshot }

export interface MemoryQuery {
  principal: string;
  project: string;
  purpose: Exclude<Purpose, "training">;
  fingerprint?: string;
  component?: string;
  kinds?: readonly Kind[];
  /** Blob of each file at the revision in question. A file that is absent has changed. */
  blobs: Readonly<Record<string, string>>;
}
export interface Candidate {
  id: string;
  kind: Kind;
  summary: string;
  component: string;
  testedSha: string;
  /** Where to check every step yourself. */
  evidence: { baseline: string | null; fixed: string | null; reproduction: string | null; review: string; admission: string; generation: string };
  rollbackSha: string | null;
  epoch: number;
  use: "review-only";
}
export type Recall =
  | { status: "found"; candidates: readonly Candidate[]; failedApproaches: readonly Candidate[]; disputed: readonly Candidate[] }
  | { status: "insufficient-evidence" };
const NOTHING: Recall = Object.freeze({ status: "insufficient-evidence" });

export interface Note { id: string; summary: string; problems: readonly string[] }
export interface ReaderOptions {
  authority: AuthorityPort;
  policy: PolicyPort;
  now: () => number;
  /** Sealed task IDs. Nothing learned from one of them may be recalled. */
  holdout: ReadonlySet<string>;
}

export class MemoryReader {
  #o: ReaderOptions;
  #records = new Map<string, MemoryRecord>();
  #notes = new Map<string, Note>();
  #epoch: number;

  /** `epoch` is the highest one already observed, for a reader that starts from a saved cache. */
  constructor(options: ReaderOptions, records: readonly MemoryRecord[] = [], epoch = 0) {
    this.#o = options;
    this.#epoch = epoch;
    for (const record of records) this.add(record);
  }

  /** Evidence that is incomplete, contaminated or model output alone is kept apart as a note. Notes are never recalled. */
  add(value: MemoryRecord): { id: string; accepted: boolean; problems: readonly string[] } {
    const record = structuredClone(value), id = recordId(record);
    const problems = evidenceProblems(record);
    if (record.sourceTasks.some((task) => this.#o.holdout.has(task))) problems.push("holdout-lineage");
    if (problems.length) this.#notes.set(id, { id, summary: record.summary, problems });
    else this.#records.set(id, record);
    return { id, accepted: problems.length === 0, problems };
  }
  notes(): readonly Note[] { return [...this.#notes.values()]; }
  records(): readonly MemoryRecord[] { return structuredClone([...this.#records.values()]); }
  get epoch(): number { return this.#epoch; }

  /** Null when the authority cannot be read, is switched off, has gone back in time, or has no current generation. */
  #authority(): AuthoritySnapshot | null {
    let s: AuthoritySnapshot;
    try { s = this.#o.authority.snapshot(); } catch { return null; }
    if (!Number.isSafeInteger(s.epoch) || s.epoch < this.#epoch) return null;
    this.#epoch = s.epoch;
    return s.killSwitchEngaged !== false || s.generation === null || s.generation.epoch !== s.epoch || this.#o.now() >= s.generation.expiresAt ? null : s;
  }

  /** IDs usable now. A record falls with any record it rests on, and a cycle supports nothing. */
  #current(s: AuthoritySnapshot, query: MemoryQuery): Set<string> {
    const now = this.#o.now(), state = new Map<string, boolean | "open">();
    const own = (id: string, r: MemoryRecord): boolean => {
      // Asked for each record, by its own digest: a permission for one is not a permission for the next.
      if (!allowed(this.#o.policy, { principal: query.principal, project: r.project, classification: ["internal"], purpose: query.purpose, operation: "retrieve", origin: "memory", subject: id.slice(2), now })) return false;
      const a = r.admissionId !== null && Object.hasOwn(s.admissions, r.admissionId) ? s.admissions[r.admissionId] : undefined;
      return a !== undefined && a.state === "approved" && a.subject === id && a.project === r.project && a.testedSha === r.testedSha &&
        a.reviewer === r.review?.by && s.reviewers.includes(a.reviewer) && now < a.expiresAt && a.rights[query.purpose] === "granted" &&
        (s.generation as { admissions: readonly string[] }).admissions.includes(r.admissionId as string) &&
        r.project === query.project && r.applies.every(({ path, blob }) => Object.hasOwn(query.blobs, path) && query.blobs[path] === blob) &&
        !r.sourceTasks.some((task) => this.#o.holdout.has(task));
    };
    const holds = (id: string): boolean => {
      const seen = state.get(id);
      if (seen !== undefined) return seen === true;
      const r = this.#records.get(id);
      if (!r) return false;
      state.set(id, "open");
      const ok = own(id, r) && r.derivedFrom.every(holds);
      state.set(id, ok);
      return ok;
    };
    return new Set([...this.#records.keys()].filter(holds));
  }

  recall(query: MemoryQuery): Recall {
    if ((query.purpose as Purpose) === "training" || (query.fingerprint === undefined && query.component === undefined)) return NOTHING;
    const s = this.#authority();
    if (!s) return NOTHING;
    const current = this.#current(s, query);
    const usable = [...current].map((id) => [id, this.#records.get(id) as MemoryRecord] as const);
    // A replacement counts only while it is itself usable. If it falls, the older record must still stand on its own.
    const replaced = new Set(usable.filter(([, r]) => r.supersedes !== null && this.#records.get(r.supersedes)?.component === r.component).map(([, r]) => r.supersedes));
    const matches = usable.filter(([id, r]) => !replaced.has(id) &&
      (query.fingerprint === undefined || r.fingerprint === query.fingerprint) && (query.component === undefined || r.component === query.component) &&
      (query.kinds === undefined || query.kinds.includes(r.kind))).sort(([a], [b]) => byText(a, b));
    // The same patch for the same failure, recorded as working and as not working: neither is offered as an answer.
    const verdicts = new Map<string, Set<Kind>>();
    const claim = (r: MemoryRecord) => (r.patch ? `${r.fingerprint}:${r.patch.digest}` : null);
    for (const [, r] of usable) { const c = claim(r); if (c) verdicts.set(c, (verdicts.get(c) ?? new Set()).add(r.kind)); }
    const inDispute = (r: MemoryRecord) => (verdicts.get(claim(r) ?? "")?.size ?? 0) > 1;

    const show = ([id, r]: readonly [string, MemoryRecord]): Candidate => ({
      id, kind: r.kind, summary: r.summary, component: r.component, testedSha: r.testedSha, rollbackSha: r.rollbackSha, epoch: s.epoch, use: "review-only",
      evidence: { baseline: r.baseline?.receipt ?? null, fixed: r.fixed?.receipt ?? null, reproduction: r.reproduction?.receipt ?? null,
        review: (r.review as { receipt: string }).receipt, admission: r.admissionId as string, generation: (s.generation as { digest: string }).digest },
    });
    const out = { candidates: matches.filter(([, r]) => !inDispute(r) && r.kind !== "negative").map(show),
      failedApproaches: matches.filter(([, r]) => !inDispute(r) && r.kind === "negative").map(show), disputed: matches.filter(([, r]) => inDispute(r)).map(show) };
    if (this.#authority()?.epoch !== s.epoch) return NOTHING;
    return matches.length ? { status: "found", ...out } : NOTHING;
  }
}
