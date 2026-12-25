// Reads verified engineering memory (#15). It holds evidence, never authority: on
// every query the current admissions, generation and epoch come from outside, and
// a record that is not covered by them right now does not exist for the caller.
//
// A result is a candidate explanation for a person to review. There is no way to
// apply one from here.
import { byText } from "../research/canonical.ts";
import { allowed, type PolicyPort, type Purpose, type Rights } from "../research/ports.ts";
import { ESTABLISHES, evidenceProblems, recordId, type Kind, type MemoryRecord, type Statement } from "./records.ts";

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
  topic?: string;
  kinds?: readonly Kind[];
  /** Blob of each file at the revision in question. A file that is absent has changed. */
  blobs: Readonly<Record<string, string>>;
}
export interface Candidate {
  id: string;
  kind: Kind;
  /** The words of its author. Only `establishes` says what the evidence shows. */
  summary: string;
  establishes: string;
  statement: Statement | null;
  component: string;
  testedSha: string;
  /** Where to check every step yourself. */
  evidence: { baseline: string | null; fixed: string | null; reproduction: string | null; review: string; admission: string; generation: string };
  rollbackSha: string | null;
  epoch: number;
  use: "review-only";
}
export type Recall =
  | { status: "found"; candidates: readonly Candidate[]; failedApproaches: readonly Candidate[]; /** Text that is known to be wrong. */ wrongDocuments: readonly Candidate[]; disputed: readonly Candidate[] }
  | { status: "insufficient-evidence" };
const NOTHING: Recall = Object.freeze({ status: "insufficient-evidence" });

export interface Note { id: string; summary: string; problems: readonly string[] }
export interface ReaderOptions {
  authority: AuthorityPort;
  policy: PolicyPort;
  now: () => number;
  /** Sealed task IDs. Nothing learned from one of them may be recalled. */
  holdout: ReadonlySet<string>;
  /** The lines of a file at a commit, read from Git, or null. Without it no quote can be checked, and a record that quotes stays a note. */
  source?: (at: { sha: string; path: string; blob: string; startLine: number; endLine: number }) => string | null;
  /** How long evidence of a kind may be used after it was gathered. */
  maxAgeMs?: Partial<Readonly<Record<Kind, number>>>;
}
const DAY = 86_400_000;
export const MAX_AGE_MS: Partial<Readonly<Record<Kind, number>>> = Object.freeze({ fact: 180 * DAY, document: 180 * DAY, bug: 90 * DAY, hypothesis: 90 * DAY, "pull-request": 180 * DAY, decision: 365 * DAY });
export interface Standing { readonly id: string; readonly kind: Kind; readonly usable: boolean; readonly reasons: readonly string[] }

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
    for (const q of record.statement?.quotes ?? []) {
      const blob = record.applies.find((a) => a.path === q.path)?.blob;
      let text: string | null | undefined;
      try { text = blob && this.#o.source?.({ sha: record.testedSha, path: q.path, blob, startLine: q.startLine, endLine: q.endLine }); } catch { text = null; }
      if (text !== q.text) { problems.push(this.#o.source ? "quote-not-in-source" : "quotes-not-checked"); break; }
    }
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

  /** Why each record cannot be used now; an empty list if it can. A record falls with any record it rests on, and a cycle supports nothing. Null: the caller may not know about it. */
  #current(s: AuthoritySnapshot, query: MemoryQuery): Map<string, readonly string[] | null> {
    const now = this.#o.now(), state = new Map<string, readonly string[] | null | "open">();
    const maxAge = this.#o.maxAgeMs ?? MAX_AGE_MS;
    const own = (id: string, r: MemoryRecord): string[] | null => {
      // Asked for each record, by its own digest: a permission for one is not a permission for the next.
      if (!allowed(this.#o.policy, { principal: query.principal, project: r.project, classification: ["internal"], purpose: query.purpose, operation: "retrieve", origin: "memory", subject: id.slice(2), now }) || r.project !== query.project || r.sourceTasks.some((task) => this.#o.holdout.has(task))) return null;
      const a = r.admissionId !== null && Object.hasOwn(s.admissions, r.admissionId) ? s.admissions[r.admissionId] : undefined;
      const out: string[] = [];
      const need = (ok: boolean, code: string) => void (ok || out.push(code));
      need(a !== undefined && a.state === "approved" && a.subject === id && a.project === r.project && a.testedSha === r.testedSha &&
        a.reviewer === r.review?.by && s.reviewers.includes(a.reviewer) && a.rights[query.purpose] === "granted" &&
        (s.generation as { admissions: readonly string[] }).admissions.includes(r.admissionId as string), "not-admitted");
      need(a === undefined || now < a.expiresAt, "admission-expired");
      need(r.applies.every(({ path, blob }) => Object.hasOwn(query.blobs, path) && query.blobs[path] === blob), "file-changed");
      const limit = maxAge[r.kind];
      // Evidence from the future has a wrong date, and then its age says nothing.
      need(r.observedAt === undefined || (now >= r.observedAt && (limit === undefined || now - r.observedAt < limit)), "evidence-too-old");
      // The fact has to speak about the same thing and say something else, or the document is not wrong.
      need(r.kind !== "document" || r.derivedFrom.some((x) => { const f = this.#records.get(x); return f?.kind === "fact" && f.statement?.topic === r.statement?.topic && f.statement?.value !== r.statement?.value; }), "no-fact-against-it");
      return out;
    };
    const holds = (id: string): boolean => {
      const seen = state.get(id);
      if (seen !== undefined) return Array.isArray(seen) && !seen.length;
      const r = this.#records.get(id);
      if (!r) return false;
      state.set(id, "open");
      const problems = own(id, r);
      if (problems && !r.derivedFrom.every(holds)) problems.push("rests-on-an-unusable-record");
      state.set(id, problems);
      return problems !== null && !problems.length;
    };
    for (const id of this.#records.keys()) holds(id);
    return state as Map<string, readonly string[] | null>;
  }

  /** For whoever looks after the memory: what can be used now, and why the rest cannot. A record the caller may not read is not mentioned. */
  standing(query: Pick<MemoryQuery, "principal" | "project" | "purpose" | "blobs">): readonly Standing[] | null {
    if ((query.purpose as Purpose) === "training") return null;
    const s = this.#authority();
    if (!s) return null;
    const out = [...this.#current(s, query)].flatMap(([id, reasons]) => (reasons ? [{ id, kind: (this.#records.get(id) as MemoryRecord).kind, usable: !reasons.length, reasons }] : [])).sort((a, b) => byText(a.id, b.id));
    return this.#authority()?.epoch === s.epoch ? out : null;
  }

  recall(query: MemoryQuery): Recall {
    if ((query.purpose as Purpose) === "training" || (query.fingerprint === undefined && query.component === undefined && query.topic === undefined)) return NOTHING;
    const s = this.#authority();
    if (!s) return NOTHING;
    const usable = [...this.#current(s, query)].filter(([, reasons]) => reasons?.length === 0).map(([id]) => [id, this.#records.get(id) as MemoryRecord] as const);
    // A replacement counts only while it is itself usable. If it falls, the older record must still stand on its own.
    const replaced = new Set(usable.filter(([, r]) => r.supersedes !== null && this.#records.get(r.supersedes)?.component === r.component).map(([, r]) => r.supersedes));
    const matches = usable.filter(([id, r]) => !replaced.has(id) &&
      (query.fingerprint === undefined || r.fingerprint === query.fingerprint) && (query.component === undefined || r.component === query.component) && (query.topic === undefined || r.statement?.topic === query.topic) &&
      (query.kinds === undefined || query.kinds.includes(r.kind))).sort(([a], [b]) => byText(a, b));
    // The same patch for the same failure, recorded as working and as not working: neither is offered as an answer.
    const verdicts = new Map<string, Set<Kind>>();
    const claim = (r: MemoryRecord) => (r.patch ? `${r.fingerprint}:${r.patch.digest}` : null);
    for (const [, r] of usable) { const c = claim(r); if (c) verdicts.set(c, (verdicts.get(c) ?? new Set()).add(r.kind)); }
    // Two statements about one topic that cannot both hold: other values, or a value that was tried and refuted.
    const said = new Map<string, Set<string>>(), refuted = new Set<string>();
    const point = (x: Statement) => JSON.stringify([x.topic, x.value]);
    for (const [id, r] of usable) if (r.statement && !replaced.has(id)) {
      if (r.kind === "hypothesis") refuted.add(point(r.statement));
      else if (r.kind !== "document") said.set(r.statement.topic, (said.get(r.statement.topic) ?? new Set()).add(r.statement.value));
    }
    const contradicted = ({ kind, statement: x }: MemoryRecord) => x !== undefined && kind !== "document" &&
      (kind === "hypothesis" ? said.get(x.topic)?.has(x.value) === true : (said.get(x.topic)?.size ?? 0) > 1 || refuted.has(point(x)));
    const inDispute = (r: MemoryRecord) => (verdicts.get(claim(r) ?? "")?.size ?? 0) > 1 || contradicted(r);

    const show = ([id, r]: readonly [string, MemoryRecord]): Candidate => ({
      id, kind: r.kind, summary: r.summary, establishes: ESTABLISHES[r.kind], statement: r.statement ?? null, component: r.component, testedSha: r.testedSha, rollbackSha: r.rollbackSha, epoch: s.epoch, use: "review-only",
      evidence: { baseline: r.baseline?.receipt ?? null, fixed: r.fixed?.receipt ?? null, reproduction: r.reproduction?.receipt ?? null,
        review: (r.review as { receipt: string }).receipt, admission: r.admissionId as string, generation: (s.generation as { digest: string }).digest },
    });
    const clear = (kinds: readonly Kind[], want: boolean) => matches.filter(([, r]) => !inDispute(r) && kinds.includes(r.kind) === want).map(show);
    const out = { candidates: clear(["negative", "hypothesis", "document"], false), failedApproaches: clear(["negative", "hypothesis"], true), wrongDocuments: clear(["document"], true), disputed: matches.filter(([, r]) => inDispute(r)).map(show) };
    if (this.#authority()?.epoch !== s.epoch) return NOTHING;
    return matches.length ? { status: "found", ...out } : NOTHING;
  }
}
