// Reads verified engineering memory (#15). It holds evidence, never authority: on
// every query the current admissions, generation and epoch come from outside, and
// a record that is not covered by them right now does not exist for the caller.
//
// A result is a candidate explanation for a person to review. There is no way to
// apply one from here.
import { byText } from "../research/canonical.ts";
import { allowed, type PolicyPort, type Purpose, type Rights } from "../research/ports.ts";
import { ESTABLISHES, evidenceProblems, sameValue, recordId, type Kind, type MemoryRecord, type Statement } from "./records.ts";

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
  /** Whether every source behind a note still may be used (`Lineage.live`, #293). With it, a note of which nobody recorded the origin is not recalled. */
  origin?: (project: string, id: string) => boolean;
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
  records(): readonly MemoryRecord[] { return structuredClone([...this.#records].filter(([id, r]) => this.#stands(r.project, id)).map(([, r]) => r)); }
  get epoch(): number { return this.#epoch; }

  #stands(project: string, id: string): boolean {
    try { return this.#o.origin === undefined || this.#o.origin(project, id) === true; } catch { return false; }
  }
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
    const maxAge = { ...MAX_AGE_MS, ...Object.fromEntries(Object.entries(this.#o.maxAgeMs ?? {}).filter(([, ms]) => ms !== undefined)) };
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
      need(this.#o.origin === undefined || this.#stands(r.project, id), "source-withdrawn");
      const given = r.applies.filter(({ path }) => Object.hasOwn(query.blobs, path));
      need(given.length === r.applies.length, "file-not-checked");
      need(given.every(({ path, blob }) => query.blobs[path] === blob), "file-changed");
      const limit = maxAge[r.kind];
      // Evidence from the future has a wrong date, and then its age says nothing.
      need(r.observedAt === undefined || (now >= r.observedAt && (limit === undefined || now - r.observedAt < limit)), "evidence-too-old");
      return out;
    };
    const holds = (id: string): boolean => {
      const seen = state.get(id);
      if (seen !== undefined) return Array.isArray(seen) && !seen.length;
      const r = this.#records.get(id);
      if (!r) return false;
      state.set(id, "open");
      let problems = own(id, r);
      if (problems && !r.derivedFrom.map(holds).every(Boolean)) problems.push("rests-on-an-unusable-record");
      // What rests on a hidden record would tell of it.
      if (r.derivedFrom.some((x) => this.#records.has(x) && state.get(x) === null)) problems = null;
      state.set(id, problems);
      return problems !== null && !problems.length;
    };
    for (const id of this.#records.keys()) holds(id);
    // A document is wrong only while a fact on the same topic says otherwise, and nobody replaced or disputes that fact.
    const view = this.#view(state as Map<string, readonly string[] | null>);
    const opposed = (r: MemoryRecord) => r.derivedFrom.some((x) => { const f = this.#records.get(x); return f?.kind === "fact" && !view.replaced.has(x) && !view.disputed.has(x) && f.statement?.topic === r.statement?.topic && sameValue(f.statement?.value ?? "") !== sameValue(r.statement?.value ?? ""); });
    const fallen = new Set<string>();
    for (const [id, reasons] of state) if (Array.isArray(reasons) && !reasons.length && (this.#records.get(id) as MemoryRecord).kind === "document" && !opposed(this.#records.get(id) as MemoryRecord)) { reasons.push("no-fact-against-it"); fallen.add(id); }
    for (const id of fallen) for (const [other, reasons] of state) if (Array.isArray(reasons) && !reasons.length && (this.#records.get(other) as MemoryRecord).derivedFrom.includes(id)) { reasons.push("rests-on-an-unusable-record"); fallen.add(other); }
    return state as Map<string, readonly string[] | null>;
  }

  /** Which usable records were replaced, and which cannot all hold. A record that rests on a disputed one is disputed too. */
  #view(state: ReadonlyMap<string, readonly string[] | null>): { replaced: ReadonlySet<string>; disputed: ReadonlySet<string> } {
    const usable = [...state].filter(([, reasons]) => reasons?.length === 0).map(([id]) => [id, this.#records.get(id) as MemoryRecord] as const);
    // A replacement counts only while it is itself usable. If it falls, the older record must still stand on its own.
    // A statement is replaced only by a fact or decision on its topic, or by the explanation that was tried and refutes it. A remark or a wrong document does not answer it.
    const answers = (r: MemoryRecord, old: Statement) => r.statement?.topic === old.topic && (r.kind === "fact" || r.kind === "decision" || (r.kind === "hypothesis" && sameValue(r.statement.value) === sameValue(old.value)));
    const replaced = new Set(usable.flatMap(([, r]) => { const old = r.supersedes === null ? undefined : this.#records.get(r.supersedes); return old?.component === r.component && (!old.statement || answers(r, old.statement)) ? [r.supersedes as string] : []; }));
    // The same patch for the same failure, recorded as working and as not working: neither is offered as an answer.
    const verdicts = new Map<string, Set<Kind>>();
    const claim = (r: MemoryRecord) => (r.patch ? `${r.fingerprint}:${r.patch.digest}` : null);
    for (const [, r] of usable) { const c = claim(r); if (c) verdicts.set(c, (verdicts.get(c) ?? new Set()).add(r.kind)); }
    // Two statements about one topic that cannot both hold: other values, or a value that was tried and refuted.
    const said = new Map<string, Set<string>>(), refuted = new Set<string>();
    const point = (x: Statement) => JSON.stringify([x.topic, sameValue(x.value)]);
    for (const [id, r] of usable) if (r.statement && !replaced.has(id)) {
      if (r.kind === "hypothesis") refuted.add(point(r.statement));
      else if (r.kind !== "document") said.set(r.statement.topic, (said.get(r.statement.topic) ?? new Set()).add(sameValue(r.statement.value)));
    }
    const contradicted = ({ kind, statement: x }: MemoryRecord) => x !== undefined && kind !== "document" &&
      (kind === "hypothesis" ? said.get(x.topic)?.has(sameValue(x.value)) === true : (said.get(x.topic)?.size ?? 0) > 1 || refuted.has(point(x)));
    // What rests on a fact falls with it, also when a newer fact says otherwise.
    const overturned = usable.flatMap(([, r]) => { const old = r.supersedes !== null && replaced.has(r.supersedes) ? this.#records.get(r.supersedes) : undefined; return old?.statement && r.statement && (r.kind === "hypothesis" || sameValue(old.statement.value) !== sameValue(r.statement.value)) ? [r.supersedes as string] : []; });
    const disputed = new Set([...overturned, ...usable.filter(([id, r]) => !replaced.has(id) && ((verdicts.get(claim(r) ?? "")?.size ?? 0) > 1 || contradicted(r))).map(([id]) => id)]);
    // What only aged out, or rests on a file nobody passed in, answers nothing. It was not refuted either, so it still speaks against others.
    const SILENT = ["evidence-too-old", "file-not-checked", "admission-expired"], known = new Map<string, boolean>();
    const silent = (id: string): boolean => {
      const seen = known.get(id), why = state.get(id);
      if (seen !== undefined || !why) return seen ?? false;
      // A record that rests on itself supports nothing.
      known.set(id, false);
      const yes = why.every((x) => SILENT.includes(x) || (x === "rests-on-an-unusable-record" && (this.#records.get(id) as MemoryRecord).derivedFrom.every(silent)));
      known.set(id, yes);
      return yes;
    };
    for (const [gid, why] of state) {
      const g = this.#records.get(gid) as MemoryRecord, x = g.statement;
      if (!why?.length || g.kind === "document" || replaced.has(gid) || !silent(gid)) continue;
      for (const [id, r] of usable) if (!replaced.has(id)) {
        const same = x !== undefined && r.statement?.topic === x.topic && r.kind !== "document" ? sameValue(r.statement.value) === sameValue(x.value) : null;
        const against = same !== null && ((r.kind === "hypothesis") !== (g.kind === "hypothesis") ? same : !same && r.kind !== "hypothesis");
        // Newer evidence outlives a statement that has aged out. A run of the same patch that ended otherwise has no such date.
        if ((against && !(why.includes("evidence-too-old") && (r.observedAt ?? -1) > (g.observedAt ?? -1))) || (claim(g) !== null && claim(g) === claim(r) && g.kind !== r.kind)) disputed.add(id);
      }
    }
    // A set visits what is added while it is walked.
    for (const id of disputed) for (const [other, r] of usable) if (r.derivedFrom.includes(id)) disputed.add(other);
    return { replaced, disputed };
  }

  /** For whoever looks after the memory: what can be used now, and why the rest cannot. A record the caller may not read is not mentioned. */
  standing(query: Pick<MemoryQuery, "principal" | "project" | "purpose" | "blobs">): readonly Standing[] | null {
    if ((query.purpose as Purpose) === "training") return null;
    const s = this.#authority();
    if (!s) return null;
    const out = [...this.#current(s, query)].flatMap(([id, reasons]) => (reasons ? [{ id, kind: (this.#records.get(id) as MemoryRecord).kind, usable: !reasons.length, reasons }] : [])).sort((a, b) => byText(a.id, b.id));
    return this.#authority()?.epoch === s.epoch && out.every((x) => !x.usable || this.#stands(query.project, x.id)) ? out : null;
  }

  recall(query: MemoryQuery): Recall {
    if ((query.purpose as Purpose) === "training" || (query.fingerprint === undefined && query.component === undefined && query.topic === undefined)) return NOTHING;
    const s = this.#authority();
    if (!s) return NOTHING;
    const state = this.#current(s, query), { replaced, disputed } = this.#view(state);
    const usable = [...state].filter(([, reasons]) => reasons?.length === 0).map(([id]) => [id, this.#records.get(id) as MemoryRecord] as const);
    const matches = usable.filter(([id, r]) => !replaced.has(id) &&
      (query.fingerprint === undefined || r.fingerprint === query.fingerprint) && (query.component === undefined || r.component === query.component) && (query.topic === undefined || r.statement?.topic === query.topic) &&
      (query.kinds === undefined || query.kinds.includes(r.kind))).sort(([a], [b]) => byText(a, b));
    const show = ([id, r]: readonly [string, MemoryRecord]): Candidate => ({
      id, kind: r.kind, summary: r.summary, establishes: ESTABLISHES[r.kind], statement: structuredClone(r.statement ?? null), component: r.component, testedSha: r.testedSha, rollbackSha: r.rollbackSha, epoch: s.epoch, use: "review-only",
      evidence: { baseline: r.baseline?.receipt ?? null, fixed: r.fixed?.receipt ?? null, reproduction: r.reproduction?.receipt ?? null,
        review: (r.review as { receipt: string }).receipt, admission: r.admissionId as string, generation: (s.generation as { digest: string }).digest },
    });
    const clear = (kinds: readonly Kind[], want: boolean) => matches.filter(([id, r]) => !disputed.has(id) && kinds.includes(r.kind) === want).map(show);
    const out = { candidates: clear(["negative", "hypothesis", "document"], false), failedApproaches: clear(["negative", "hypothesis"], true), wrongDocuments: clear(["document"], true), disputed: matches.filter(([id]) => disputed.has(id)).map(show) };
    if (this.#authority()?.epoch !== s.epoch) return NOTHING;
    // A source can be withdrawn without a new epoch. Then the other notes were weighed against one that is gone.
    if (usable.some(([id, r]) => !this.#stands(r.project, id))) return NOTHING;
    return matches.length ? { status: "found", ...out } : NOTHING;
  }
}
